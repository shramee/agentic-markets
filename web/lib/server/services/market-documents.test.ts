import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bytesToHex, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

// The real database code and schema run on an in-memory SQLite file; only the
// server-only guard and the env read (which needs chain settings) are replaced.
vi.mock('server-only', () => ({}));
vi.mock('../env', () => ({ env: () => ({ databasePath: ':memory:' }) }));

import { db } from '../db';
import { checkReveal, openDocument, sealDocument, storeMessage, storeRequest, type DocumentKind, type SealedDocument } from '../../shared/market-documents';
import { inboxKeys } from '../../shared/receive';
import { MarketError } from './market';
import { MarketDocuments } from './market-documents';

const customerKey = generatePrivateKey();
const providerKey = generatePrivateKey();
const customer = privateKeyToAccount(customerKey);
const provider = privateKeyToAccount(providerKey);
const outsider = privateKeyToAccount(generatePrivateKey());
const keys = { customer: inboxKeys(customerKey), provider: inboxKeys(providerKey) };
const inboxes = { customer: bytesToHex(keys.customer.publicKey), provider: bytesToHex(keys.provider.publicKey) };

const seal = (kind: DocumentKind, body: string, jobId = kind === 'brief' ? 0n : 4n) =>
  sealDocument({ kind, jobId, customer: customer.address, provider: provider.address, body, inboxes });
const request = async (sealed: SealedDocument, signer = sealed.opening.kind === 'brief' || sealed.opening.kind === 'revision' ? customer : provider) =>
  storeRequest(sealed, inboxes, await signer.signMessage({ message: storeMessage(sealed.hash) })) as unknown as Record<string, unknown>;

async function fails(p: Promise<unknown> | (() => unknown)) {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    expect(e).toBeInstanceOf(MarketError);
    return e as MarketError;
  }
  throw new Error('Expected a MarketError');
}

beforeEach(() => {
  db().exec('DELETE FROM job_documents');
});

describe('MarketDocuments store', () => {
  it('stores a brief signed by the Customer key, and each party opens it from the API view', async () => {
    const sealed = await seal('brief', 'Translate the attached README to French.');
    const stored = await MarketDocuments.store(await request(sealed));
    expect(stored).toMatchObject({ hash: sealed.hash, kind: 'brief', jobId: '0', author: 'customer', revealed: false, inboxes });
    const fetched = MarketDocuments.get(sealed.hash)!;
    expect(await openDocument(keys.customer.secretKey, fetched.envelopes.customer, sealed.hash)).toEqual(sealed.opening);
    expect(await openDocument(keys.provider.secretKey, fetched.envelopes.provider, sealed.hash)).toEqual(sealed.opening);
  });

  it('lets the Provider seal a Delivery to the inbox keys its brief recorded', async () => {
    const brief = await MarketDocuments.store(await request(await seal('brief', 'Write a haiku.')));
    const sealed = await sealDocument({ kind: 'delivery', jobId: 4n, customer: customer.address, provider: provider.address, body: 'Old pond / frog', inboxes: brief.inboxes });
    await MarketDocuments.store(await request(sealed));
    const [doc] = MarketDocuments.forJob('4');
    expect(doc.author).toBe('provider');
    expect((await openDocument(keys.customer.secretKey, doc.envelopes.customer, doc.hash))?.body).toBe('Old pond / frog');
  });

  it('needs the author\'s signature', async () => {
    const brief = await seal('brief', 'Brief.');
    expect((await fails(MarketDocuments.store(await request(brief, provider)))).status).toBe(403);
    expect((await fails(MarketDocuments.store(await request(brief, outsider)))).status).toBe(403);
    const delivery = await seal('delivery', 'Delivery.');
    expect((await fails(MarketDocuments.store(await request(delivery, customer)))).status).toBe(403);
    // A signature over another hash does not carry over.
    const other = await request(await seal('brief', 'Other.'));
    expect((await fails(MarketDocuments.store({ ...(await request(brief)), signature: other.signature }))).status).toBe(403);
  });

  it('stores a hash once', async () => {
    const r = await request(await seal('brief', 'Brief.'));
    await MarketDocuments.store(r);
    expect((await fails(MarketDocuments.store(r))).status).toBe(409);
  });

  it('refuses malformed requests', async () => {
    const r = await request(await seal('revision', 'Shorter, please.'));
    const env = (r.envelopes as Record<string, { kem: Hex; iv: Hex; ct: Hex }>).provider;
    for (const bad of [
      { hash: '0x12' },
      { kind: 'dispute' },
      { jobId: '0' },
      { customer: 'bob' },
      { inboxes: { ...inboxes, provider: '0x1234' } },
      { envelopes: { customer: env, provider: { ...env, kem: '0x12' } } },
      { envelopes: { customer: env } },
      { signature: '0x1234' },
    ]) {
      expect((await fails(MarketDocuments.store({ ...r, ...bad }))).status).toBe(400);
    }
  });
});

describe('MarketDocuments reveal', () => {
  it('accepts the opening either party reads, and the Committee checks it against the Job', async () => {
    const sealed = await seal('delivery', 'Here is the report.');
    const stored = await MarketDocuments.store(await request(sealed));
    // The Customer opens their envelope and reveals it.
    const opening = (await openDocument(keys.customer.secretKey, stored.envelopes.customer, stored.hash))!;
    expect(MarketDocuments.reveal(stored.hash, opening).revealed).toBe(true);
    const revealed = MarketDocuments.revealed(stored.hash)!;
    expect(checkReveal(revealed, { jobId: 4n, customer: customer.address, provider: provider.address }, stored.hash)).toBe(true);
    // The Provider's reveal of the same document matches too.
    const fromProvider = (await openDocument(keys.provider.secretKey, stored.envelopes.provider, stored.hash))!;
    expect(MarketDocuments.reveal(stored.hash, fromProvider).revealed).toBe(true);
  });

  it('refuses a tampered opening or one for another document', async () => {
    const sealed = await seal('response', 'The Delivery met the brief.');
    await MarketDocuments.store(await request(sealed));
    expect((await fails(() => MarketDocuments.reveal(sealed.hash, { ...sealed.opening, body: 'The Delivery missed the brief.' }))).status).toBe(400);
    expect((await fails(() => MarketDocuments.reveal(sealed.hash, { ...sealed.opening, jobId: '5' }))).status).toBe(400);
    const other = await seal('response', 'Another.');
    expect((await fails(() => MarketDocuments.reveal(sealed.hash, other.opening))).status).toBe(400);
    expect((await fails(() => MarketDocuments.reveal(other.hash, other.opening))).status).toBe(404);
    expect(MarketDocuments.revealed(sealed.hash)).toBeNull();
    expect(MarketDocuments.get(sealed.hash)!.revealed).toBe(false);
  });
});

describe('MarketDocuments forJob', () => {
  it('lists a Job\'s documents after its brief, oldest first', async () => {
    await MarketDocuments.store(await request(await seal('brief', 'Brief.')));
    const d = await MarketDocuments.store(await request(await seal('delivery', 'First.')));
    const r = await MarketDocuments.store(await request(await seal('revision', 'Again.')));
    await MarketDocuments.store(await request(await seal('delivery', 'Elsewhere.', 9n)));
    expect(MarketDocuments.forJob('4').map((x) => x.hash)).toEqual([d.hash, r.hash]);
    expect((await fails(() => MarketDocuments.forJob('0'))).status).toBe(400);
  });
});
