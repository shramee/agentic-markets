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
const request = async (sealed: SealedDocument, signer = sealed.opening.kind === 'brief' || sealed.opening.kind === 'revision' || sealed.opening.kind === 'dispute' ? customer : provider) =>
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
    expect(await openDocument(keys.customer.secretKey, fetched.envelopes.customer, 'brief', sealed.hash)).toEqual(sealed.opening);
    expect(await openDocument(keys.provider.secretKey, fetched.envelopes.provider, 'brief', sealed.hash)).toEqual(sealed.opening);
  });

  it('lets the Provider seal a Delivery to the Customer inbox its brief recorded', async () => {
    const sealedBrief = await seal('brief', 'Write a haiku.');
    await MarketDocuments.store(await request(sealedBrief));
    // The Provider finds the brief by the Job's on-chain briefHash.
    const brief = MarketDocuments.get(sealedBrief.hash)!;
    const sealed = await sealDocument({ kind: 'delivery', jobId: 4n, customer: customer.address, provider: provider.address, body: 'Old pond / frog', inboxes: { customer: brief.inboxes.customer, provider: inboxes.provider } });
    await MarketDocuments.store(await request(sealed));
    const [doc] = MarketDocuments.forJob('4', customer.address, provider.address);
    expect(doc.author).toBe('provider');
    expect((await openDocument(keys.customer.secretKey, doc.envelopes.customer, 'delivery', doc.hash))?.body).toBe('Old pond / frog');
  });

  it('stores a Dispute statement signed by the Customer key and refuses one signed by the Provider', async () => {
    const sealed = await seal('dispute', 'The Delivery is not what the brief asked for.');
    expect((await fails(MarketDocuments.store(await request(sealed, provider)))).status).toBe(403);
    expect((await fails(MarketDocuments.store(await request(sealed, outsider)))).status).toBe(403);
    const stored = await MarketDocuments.store(await request(sealed, customer));
    expect(stored).toMatchObject({ hash: sealed.hash, kind: 'dispute', jobId: '4', author: 'customer' });
    const [doc] = MarketDocuments.forJob('4', customer.address, provider.address);
    expect((await openDocument(keys.provider.secretKey, doc.envelopes.provider, 'dispute', doc.hash))?.body).toBe('The Delivery is not what the brief asked for.');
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
      { kind: 'complaint' },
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
    const opening = (await openDocument(keys.customer.secretKey, stored.envelopes.customer, 'delivery', stored.hash))!;
    expect(MarketDocuments.reveal(stored.hash, opening).revealed).toBe(true);
    const revealed = MarketDocuments.revealed(stored.hash)!;
    expect(checkReveal(revealed, { jobId: 4n, customer: customer.address, provider: provider.address }, 'delivery', stored.hash)).toBe(true);
    // The Provider's reveal of the same document matches too.
    const fromProvider = (await openDocument(keys.provider.secretKey, stored.envelopes.provider, 'delivery', stored.hash))!;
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

  it('refuses an opening whose kind, Job or parties differ from the stored row', async () => {
    // A Job 9 Revision, stored as if it were on Job 7: its hash still matches its own opening.
    const sealed = await sealDocument({ kind: 'revision', jobId: 9n, customer: customer.address, provider: provider.address, body: 'Redo it.', inboxes });
    const r = await request(sealed);
    await MarketDocuments.store({ ...r, jobId: '7' });
    expect((await fails(() => MarketDocuments.reveal(sealed.hash, sealed.opening))).status).toBe(400);
    for (const stored of [{ kind: 'brief', jobId: '0' }, { customer: outsider.address, signature: await outsider.signMessage({ message: storeMessage(sealed.hash) }) }, { provider: outsider.address }]) {
      db().exec('DELETE FROM job_documents');
      await MarketDocuments.store({ ...r, ...stored });
      expect((await fails(() => MarketDocuments.reveal(sealed.hash, sealed.opening))).status).toBe(400);
    }
    expect(MarketDocuments.revealed(sealed.hash)).toBeNull();
  });
});

describe('MarketDocuments forJob', () => {
  it('lists a Job\'s documents after its brief, oldest first', async () => {
    await MarketDocuments.store(await request(await seal('brief', 'Brief.')));
    const d = await MarketDocuments.store(await request(await seal('delivery', 'First.')));
    const r = await MarketDocuments.store(await request(await seal('revision', 'Again.')));
    await MarketDocuments.store(await request(await seal('delivery', 'Elsewhere.', 9n)));
    expect(MarketDocuments.forJob('4', customer.address, provider.address).map((x) => x.hash)).toEqual([d.hash, r.hash]);
    expect(MarketDocuments.forJob('4', customer.address.toLowerCase(), provider.address.toLowerCase()).map((x) => x.hash)).toEqual([d.hash, r.hash]);
    expect((await fails(() => MarketDocuments.forJob('0', customer.address, provider.address))).status).toBe(400);
    expect((await fails(() => MarketDocuments.forJob('4', null, provider.address))).status).toBe(400);
    expect((await fails(() => MarketDocuments.forJob('4', customer.address, 'bob'))).status).toBe(400);
  });

  it('leaves out a row naming another Provider, so no one seals to an outsider\'s inbox', async () => {
    const real = await MarketDocuments.store(await request(await seal('delivery', 'Real.')));
    // An outsider stores a "Delivery" on Job 4 naming the real Customer, itself as Provider, and its own inbox for both.
    const outsiderInbox = bytesToHex(inboxKeys(generatePrivateKey()).publicKey);
    const fake = await sealDocument({ kind: 'delivery', jobId: 4n, customer: customer.address, provider: outsider.address, body: 'Fake.', inboxes: { customer: outsiderInbox, provider: outsiderInbox } });
    await MarketDocuments.store(storeRequest(fake, { customer: outsiderInbox, provider: outsiderInbox }, await outsider.signMessage({ message: storeMessage(fake.hash) })) as unknown as Record<string, unknown>);
    expect(MarketDocuments.forJob('4', customer.address, provider.address).map((x) => x.hash)).toEqual([real.hash]);
    expect(MarketDocuments.forJob('4', customer.address, outsider.address).map((x) => x.hash)).toEqual([fake.hash]);
  });
});
