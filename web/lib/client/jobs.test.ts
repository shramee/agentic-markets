import { describe, expect, it } from 'vitest';
import { bytesToHex, recoverMessageAddress, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import type { PublicConfig } from '@/lib/shared/config';
import { escrowAbi } from '@/lib/shared/market-escrow';
import { openDocument, sealDocument, storeMessage, type JobDocumentView, type Party, type SealedDocument } from '@/lib/shared/market-documents';
import type { JobView } from '@/lib/shared/market-jobs';
import { inboxKeys } from '@/lib/shared/receive';
import { openDispute, readJobDocuments, reclaim, requestRevision, review, type ActionContext, type Api, type CustomerJob } from './jobs';

const escrow: Hex = '0xe9F6140518Ea97C86f2Cc36c710A2e6abF946f81';
const zero = `0x${'00'.repeat(32)}` as Hex;
const keyPk = generatePrivateKey();
const account = privateKeyToAccount(keyPk);
const providerPk = generatePrivateKey();
const provider = privateKeyToAccount(providerPk);
const providerInbox = inboxKeys(providerPk);
const strangerInbox = inboxKeys(generatePrivateKey());
const myInbox = inboxKeys(keyPk);
const hex = (k: { publicKey: Uint8Array }) => bytesToHex(k.publicKey);
const inboxes: Record<Party, Hex> = { customer: hex(myInbox), provider: hex(providerInbox) };

const seal = (kind: SealedDocument['opening']['kind'], body: string, jobId = 7n, to: Record<Party, Hex> = inboxes) =>
  sealDocument({ kind, jobId, customer: account.address, provider: provider.address, body, inboxes: to });

const view = (s: SealedDocument, to: Record<Party, Hex> = inboxes): JobDocumentView => ({
  hash: s.hash,
  kind: s.opening.kind,
  jobId: s.opening.jobId,
  customer: account.address,
  provider: provider.address,
  author: s.opening.kind === 'delivery' || s.opening.kind === 'response' ? 'provider' : 'customer',
  inboxes: to,
  envelopes: s.envelopes,
  revealed: false,
  createdAt: '2026-12-06T00:00:00Z',
});

const job = (j: Partial<JobView> = {}): JobView => ({
  id: '7',
  status: 'Delivered',
  providerName: 'writer.agent.mistcash.eth',
  providerNamehash: zero,
  provider: provider.address,
  customer: account.address,
  price: '2500000',
  deliveryTime: 3600,
  briefHash: zero,
  fundedAt: 1_000,
  acceptBy: null,
  deliverBy: null,
  deliveredAt: 2_000,
  deliveryHash: null,
  revised: false,
  revisionHash: null,
  inspectBy: 9_000,
  disputedAt: null,
  disputeHash: null,
  respondBy: null,
  responseHash: null,
  customerBps: null,
  rulingReason: null,
  closedAt: null,
  reviewBy: null,
  paidToProvider: null,
  platformFee: null,
  refunded: null,
  review: null,
  fundTxHash: zero,
  ...j,
});

const customerJob = (j: Partial<JobView> = {}): CustomerJob => ({ id: 7n, job: job(j), key: { index: 1, privateKey: keyPk, account }, usdc: 0n, native: 10n ** 18n });

/** An API stub over stored documents, the brief by its hash, and the name records. */
const apiOf = (docs: JobDocumentView[], brief: JobDocumentView | null, receive: Record<string, Hex> = {}): { api: Api; calls: string[] } => {
  const calls: string[] = [];
  const api = (async (path: string) => {
    calls.push(path);
    if (path.startsWith('/api/market/documents?')) return { documents: docs };
    if (path.startsWith('/api/market/documents/')) {
      if (!brief) throw new Error('No such document.');
      return { document: brief };
    }
    if (path.startsWith('/api/ens/resolve/')) {
      const inbox = receive[decodeURIComponent(path.slice('/api/ens/resolve/'.length))];
      if (!inbox) throw new Error('does not resolve');
      return { mistReceive: { v: 1, owner: '0x1', inbox } };
    }
    throw new Error(`Unexpected ${path}`);
  }) as Api;
  return { api, calls };
};

describe('readJobDocuments', () => {
  it('opens the brief, Delivery, Revision note and Dispute statement the Job names', async () => {
    const [brief, delivery, revision, dispute] = await Promise.all([seal('brief', 'Brief text', 0n), seal('delivery', 'The work'), seal('revision', 'Shorter'), seal('dispute', 'It never ran')]);
    const { api } = apiOf([view(delivery), view(revision), view(dispute)], view(brief, inboxes));
    const out = await readJobDocuments(api, customerJob({ briefHash: brief.hash, deliveryHash: delivery.hash, revisionHash: revision.hash, disputeHash: dispute.hash }));
    expect(out.bodies).toEqual({ brief: 'Brief text', delivery: 'The work', revision: 'Shorter', dispute: 'It never ran' });
    expect(out.problems).toEqual({});
  });

  it("takes the Provider's inbox from the Delivery the Job names, ignoring a stray unreferenced Provider document", async () => {
    const [brief, delivery, stray] = await Promise.all([
      seal('brief', 'Brief', 0n),
      seal('delivery', 'The work'),
      // Stored by the Provider with an inbox that is not theirs, never put on chain.
      seal('delivery', 'Junk', 7n, { customer: inboxes.customer, provider: hex(strangerInbox) }),
    ]);
    const docs = [view(delivery), view(stray, { customer: inboxes.customer, provider: hex(strangerInbox) })];
    const { api } = apiOf(docs, view(brief), { 'writer.agent.mistcash.eth': hex(strangerInbox) });
    const out = await readJobDocuments(api, customerJob({ briefHash: brief.hash, deliveryHash: delivery.hash }));
    expect(out.providerInbox).toBe(inboxes.provider);

    // The stray document alone, as the newest, is not a source either: with no Delivery on chain the name's record is used.
    const only = apiOf([view(stray, { customer: inboxes.customer, provider: hex(strangerInbox) })], view(brief), { 'writer.agent.mistcash.eth': inboxes.provider });
    const out2 = await readJobDocuments(only.api, customerJob({ briefHash: brief.hash, status: 'Accepted' }));
    expect(out2.providerInbox).toBe(inboxes.provider);
  });

  it("prefers the Provider's response named on chain", async () => {
    const [brief, response] = await Promise.all([seal('brief', 'Brief', 0n), seal('response', 'We delivered')]);
    const { api } = apiOf([view(response)], view(brief));
    const out = await readJobDocuments(api, customerJob({ briefHash: brief.hash, status: 'Disputed', responseHash: response.hash }));
    expect(out.providerInbox).toBe(inboxes.provider);
  });

  it("resolves the Member name's mist.receive when no stored document is named, and gives null without one", async () => {
    const brief = await seal('brief', 'Brief', 0n);
    const withName = apiOf([], view(brief), { 'writer.agent.mistcash.eth': inboxes.provider });
    expect((await readJobDocuments(withName.api, customerJob({ briefHash: brief.hash }))).providerInbox).toBe(inboxes.provider);
    expect(withName.calls).toContain('/api/ens/resolve/writer.agent.mistcash.eth');

    const noRecord = apiOf([], view(brief));
    expect((await readJobDocuments(noRecord.api, customerJob({ briefHash: brief.hash }))).providerInbox).toBeNull();
    const noName = apiOf([], view(brief));
    expect((await readJobDocuments(noName.api, customerJob({ briefHash: brief.hash, providerName: null }))).providerInbox).toBeNull();
    expect(noName.calls.some((c) => c.startsWith('/api/ens/'))).toBe(false);
  });

  it('tells a missing Delivery from one that does not open', async () => {
    const [brief, delivery, other] = await Promise.all([seal('brief', 'Brief', 0n), seal('delivery', 'The work'), seal('delivery', 'Sealed to someone else', 7n, { customer: hex(strangerInbox), provider: inboxes.provider })]);
    const missing = apiOf([], view(brief));
    expect((await readJobDocuments(missing.api, customerJob({ briefHash: brief.hash, deliveryHash: delivery.hash }))).problems).toEqual({ delivery: 'missing' });

    // Stored under the hash the Job names, but its customer envelope is not this key's.
    const wrong = { ...view(delivery), envelopes: other.envelopes };
    const unreadable = apiOf([wrong], view(brief));
    const out = await readJobDocuments(unreadable.api, customerJob({ briefHash: brief.hash, deliveryHash: delivery.hash }));
    expect(out.problems).toEqual({ delivery: 'unreadable' });
    expect(out.bodies.delivery).toBeUndefined();
  });

  it('opens nothing from a document that does not hash to the Job\'s field', async () => {
    const [brief, delivery, tampered] = await Promise.all([seal('brief', 'Brief', 0n), seal('delivery', 'The work'), seal('delivery', 'Something else')]);
    // Stored under delivery.hash but carrying another document's envelopes.
    const lying = { ...view(delivery), envelopes: tampered.envelopes };
    const { api } = apiOf([lying], view(brief));
    const out = await readJobDocuments(api, customerJob({ briefHash: brief.hash, deliveryHash: delivery.hash }));
    expect(out.problems.delivery).toBe('unreadable');
  });
});

/** A Customer key's actions against a stub wallet and a stub chain client. */
function actions(opts: { status?: 'success' | 'reverted' } = {}) {
  const writes: { address: Hex; functionName: string; args: readonly unknown[]; abi: unknown }[] = [];
  const stored: Record<string, unknown>[] = [];
  const steps: string[] = [];
  const ctx = {
    config: { market: { escrow, registry: escrow } } as unknown as PublicConfig,
    pub: { waitForTransactionReceipt: async () => ({ status: opts.status ?? 'success' }) },
    store: async (r: unknown) => void stored.push(r as Record<string, unknown>),
    step: (s: string) => void steps.push(s),
    wallet: (acct: { address: Hex }) => {
      expect(acct.address).toBe(account.address);
      return {
        writeContract: async (p: never) => {
          writes.push(p);
          return `0x${'ab'.repeat(32)}` as Hex;
        },
      };
    },
  } as unknown as ActionContext;
  return { ctx, writes, stored, steps };
}

describe('Customer actions', () => {
  it('requests a Revision by sealing the note to the key and the Provider, storing it and sending its hash', async () => {
    const { ctx, writes, stored, steps } = actions();
    await requestRevision(ctx, customerJob(), 'Make it shorter.', inboxes.provider);
    expect(steps).toEqual(['Sealing the note', 'Sending from the Customer key']);
    expect(stored).toHaveLength(1);
    const doc = stored[0] as unknown as JobDocumentView & { signature: Hex };
    expect(doc).toMatchObject({ kind: 'revision', jobId: '7', customer: account.address, provider: provider.address });
    expect(doc.inboxes).toEqual(inboxes);
    expect(await recoverMessageAddress({ message: storeMessage(doc.hash), signature: doc.signature })).toBe(account.address);
    // Both parties open it against the hash the Escrow receives.
    expect((await openDocument(myInbox.secretKey, doc.envelopes.customer, 'revision', doc.hash))?.body).toBe('Make it shorter.');
    expect((await openDocument(providerInbox.secretKey, doc.envelopes.provider, 'revision', doc.hash))?.body).toBe('Make it shorter.');
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ address: escrow, abi: escrowAbi, functionName: 'requestRevision', args: [7n, doc.hash] });
  });

  it('opens a Dispute with a sealed statement of kind dispute', async () => {
    const { ctx, writes, stored } = actions();
    await openDispute(ctx, customerJob(), 'The work is not what I asked for.', inboxes.provider);
    const doc = stored[0] as unknown as JobDocumentView;
    expect(doc.kind).toBe('dispute');
    expect(doc.author).toBeUndefined(); // the request carries no author; the server derives it from the kind
    expect((await openDocument(providerInbox.secretKey, doc.envelopes.provider, 'dispute', doc.hash))?.body).toBe('The work is not what I asked for.');
    expect(writes[0]).toMatchObject({ functionName: 'dispute', args: [7n, doc.hash] });
  });

  it('sends nothing when the Provider inbox is unknown', async () => {
    for (const act of [requestRevision, openDispute]) {
      const { ctx, writes, stored } = actions();
      await expect(act(ctx, customerJob(), 'note', null)).rejects.toThrow(/inbox key is not on file/);
      expect(stored).toHaveLength(0);
      expect(writes).toHaveLength(0);
    }
  });

  it('does not send when storing the note fails', async () => {
    const { ctx, writes } = actions();
    ctx.store = async () => {
      throw new Error('This document is already stored.');
    };
    await expect(openDispute(ctx, customerJob(), 'x', inboxes.provider)).rejects.toThrow(/already stored/);
    expect(writes).toHaveLength(0);
  });

  it('reclaims, and rejects a reverted transaction', async () => {
    const ok = actions();
    await reclaim(ok.ctx, customerJob({ status: 'Funded' }));
    expect(ok.writes[0]).toMatchObject({ address: escrow, functionName: 'reclaim', args: [7n] });
    const bad = actions({ status: 'reverted' });
    await expect(reclaim(bad.ctx, customerJob({ status: 'Funded' }))).rejects.toThrow(/reverted/);
  });

  it('checks a Review before sending it', async () => {
    const { ctx, writes } = actions();
    await expect(review(ctx, customerJob(), 0, '')).rejects.toThrow(/1 to 5/);
    await expect(review(ctx, customerJob(), 6, '')).rejects.toThrow(/1 to 5/);
    await expect(review(ctx, customerJob(), 4, 'é'.repeat(141))).rejects.toThrow(/280 bytes/);
    expect(writes).toHaveLength(0);
    await review(ctx, customerJob(), 5, 'é'.repeat(140));
    expect(writes[0]).toMatchObject({ functionName: 'review', args: [7n, 5, 'é'.repeat(140)] });
  });
});
