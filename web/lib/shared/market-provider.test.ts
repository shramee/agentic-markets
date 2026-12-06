import { describe, expect, it } from 'vitest';
import { bytesToHex, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount, privateKeyToAddress } from 'viem/accounts';
import type { ServiceView } from './market';
import { sealDocument, storeMessage, type JobDocumentView, type StoreDocumentRequest } from './market-documents';
import type { JobView } from './market-jobs';
import {
  ProviderError,
  acceptJob,
  checkTerms,
  declineJob,
  deliverJob,
  documentRefs,
  jobActions,
  openJobDocuments,
  respondToDispute,
  viewJob,
  type DocumentStore,
  type ProviderSigner,
} from './market-provider';
import { inboxKeys } from './receive';

const customerKey = generatePrivateKey();
const providerKey = generatePrivateKey();
const provider = privateKeyToAddress(providerKey);
const customer = privateKeyToAddress(customerKey);
const customerInbox = inboxKeys(customerKey);
const providerInbox = inboxKeys(providerKey);
const inboxes = { customer: bytesToHex(customerInbox.publicKey), provider: bytesToHex(providerInbox.publicKey) };

const usdc = (units: string | number) => `${Number(units) / 1e6} USDC`;
const service = (over: Partial<ServiceView> = {}): ServiceView => ({
  id: '1',
  provider: 'a.mistcash.eth',
  title: 'Summaries',
  description: 'd',
  tags: [],
  price: 2_000_000,
  deliveryHours: 24,
  briefInstructions: '',
  paused: false,
  createdAt: '',
  updatedAt: '',
  ...over,
});

const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex;
const job = (over: Partial<JobView> = {}): JobView => ({
  id: '3',
  status: 'Funded',
  providerName: 'a.mistcash.eth',
  providerNamehash: hash(9),
  provider,
  customer,
  price: '2000000',
  deliveryTime: 24 * 3600,
  briefHash: hash(1),
  fundedAt: 1000,
  acceptBy: 2000,
  deliverBy: null,
  deliveredAt: null,
  deliveryHash: null,
  revised: false,
  revisionHash: null,
  inspectBy: null,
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
  fundTxHash: hash(5),
  ...over,
});

describe('checkTerms', () => {
  it('matches the Service with the Job price and delivery time', () => {
    const t = checkTerms(job(), [service({ id: '1', price: 1 }), service({ id: '2' })], usdc);
    expect(t.ok).toBe(true);
    expect(t.matched?.id).toBe('2');
  });

  it('counts a paused Service', () => {
    expect(checkTerms(job(), [service({ paused: true })], usdc).ok).toBe(true);
  });

  it('reports a price mismatch', () => {
    const t = checkTerms(job({ price: '3000000' }), [service()], usdc);
    expect(t.ok).toBe(false);
    expect(t.problems).toEqual(['Summaries: price 3 USDC on chain, 2 USDC listed']);
  });

  it('reports a delivery time mismatch', () => {
    const t = checkTerms(job({ deliveryTime: 3600 }), [service()], usdc);
    expect(t.ok).toBe(false);
    expect(t.problems[0]).toContain('delivery 1h on chain, 24h listed');
  });

  it('reports both differences on one line', () => {
    const t = checkTerms(job({ price: '1', deliveryTime: 90 }), [service()], usdc);
    expect(t.problems[0]).toContain('price');
    expect(t.problems[0]).toContain('delivery 90s on chain');
  });

  it('fails with a reason when the Provider lists nothing', () => {
    const t = checkTerms(job(), [], usdc);
    expect(t.ok).toBe(false);
    expect(t.problems).toHaveLength(1);
  });
});

describe('jobActions', () => {
  it('offers deliver again after a Revision, and lists the Revision note', () => {
    const j = job({ status: 'Accepted', acceptBy: null, deliverBy: 9000, revised: true, deliveryHash: hash(2), revisionHash: hash(3) });
    expect(jobActions(j, 8000)).toEqual([{ action: 'deliver', until: 9000 }]);
    expect(documentRefs(j).map((r) => r.label)).toEqual(['Brief', 'Delivery', 'Revision note']);
  });

  it('opens accept and decline until acceptBy, inclusive', () => {
    expect(jobActions(job(), 2000).map((a) => a.action)).toEqual(['accept', 'decline']);
    expect(jobActions(job(), 2001)).toEqual([]);
  });

  it('opens deliver while Accepted until deliverBy, inclusive', () => {
    const j = job({ status: 'Accepted', acceptBy: null, deliverBy: 5000 });
    expect(jobActions(j, 5000)).toEqual([{ action: 'deliver', until: 5000 }]);
    expect(jobActions(j, 5001)).toEqual([]);
  });

  it('opens respond on a Dispute with no response until respondBy, inclusive', () => {
    const j = job({ status: 'Disputed', acceptBy: null, respondBy: 7000 });
    expect(jobActions(j, 7000)).toEqual([{ action: 'respond', until: 7000 }]);
    expect(jobActions(j, 7001)).toEqual([]);
    expect(jobActions({ ...j, responseHash: hash(8) }, 7000)).toEqual([]);
  });

  it('offers nothing on a closed Job', () => {
    expect(jobActions(job({ status: 'Released', acceptBy: null }), 0)).toEqual([]);
  });
});

/** A signer and store held in memory; `sent` records the Escrow writes. */
function harness() {
  const docs = new Map<string, JobDocumentView>();
  const sent: { fn: string; args: readonly unknown[] }[] = [];
  const account = privateKeyToAccount(providerKey);
  const signer: ProviderSigner = {
    address: provider,
    inbox: providerInbox,
    signMessage: (message) => account.signMessage({ message }),
    writeEscrow: async (fn, args) => {
      sent.push({ fn, args });
      return hash(100 + sent.length);
    },
  };
  const stored: StoreDocumentRequest[] = [];
  const store: DocumentStore = {
    get: async (h) => docs.get(h) ?? null,
    store: async (req) => {
      stored.push(req);
      docs.set(req.hash, { ...req, author: 'provider', revealed: false, createdAt: '' });
    },
  };
  return { docs, sent, stored, signer, store };
}

async function storeBrief(h: ReturnType<typeof harness>) {
  const brief = await sealDocument({ kind: 'brief', jobId: 0n, customer, provider, body: 'Summarize the paper.', inboxes });
  h.docs.set(brief.hash, { hash: brief.hash, kind: 'brief', jobId: '0', customer, provider, author: 'customer', inboxes, envelopes: brief.envelopes, revealed: false, createdAt: '' });
  return brief;
}

describe('openJobDocuments', () => {
  it('opens the brief with the Provider inbox', async () => {
    const h = harness();
    const brief = await storeBrief(h);
    const docs = await openJobDocuments(h.signer, h.store, job({ briefHash: brief.hash }));
    expect(docs).toEqual([{ label: 'Brief', kind: 'brief', hash: brief.hash, state: 'ok', body: 'Summarize the paper.' }]);
  });

  it('reports a brief the app does not hold', async () => {
    const h = harness();
    const [d] = await openJobDocuments(h.signer, h.store, job());
    expect(d.state).toBe('missing');
  });

  it('refuses a document of another Provider', async () => {
    const h = harness();
    const brief = await storeBrief(h);
    const [d] = await openJobDocuments(h.signer, h.store, job({ briefHash: brief.hash, provider: customer }));
    expect(d.state).toBe('unreadable');
  });

  it('refuses a document sealed to another inbox', async () => {
    const h = harness();
    const brief = await storeBrief(h);
    const stranger = { ...h.signer, inbox: inboxKeys(generatePrivateKey()) };
    const [d] = await openJobDocuments(stranger, h.store, job({ briefHash: brief.hash }));
    expect(d.state).toBe('unreadable');
  });

  it('lists the documents a Job points at in order', () => {
    const refs = documentRefs(job({ deliveryHash: hash(2), revisionHash: hash(3), responseHash: hash(4) }));
    expect(refs.map((r) => r.label)).toEqual(['Brief', 'Delivery', 'Revision note', 'Your response']);
  });
});

describe('acceptJob and declineJob', () => {
  const okTerms = checkTerms(job(), [service()], usdc);
  const badTerms = checkTerms(job({ price: '9' }), [service()], usdc);

  it('accepts with matching terms', async () => {
    const h = harness();
    const r = await acceptJob({ signer: h.signer, store: h.store, job: job(), terms: okTerms, at: 1500 });
    expect(r.txHash).toBe(hash(101));
    expect(h.sent).toEqual([{ fn: 'accept', args: [3n] }]);
  });

  it('refuses a terms mismatch with 409 unless acceptTerms is set', async () => {
    const h = harness();
    const call = { signer: h.signer, store: h.store, job: job({ price: '9' }), terms: badTerms, at: 1500 };
    await expect(acceptJob(call)).rejects.toMatchObject({ status: 409 });
    expect(h.sent).toEqual([]);
    await acceptJob({ ...call, acceptTerms: true });
    expect(h.sent).toHaveLength(1);
  });

  it('refuses after acceptBy', async () => {
    const h = harness();
    await expect(acceptJob({ signer: h.signer, store: h.store, job: job(), terms: okTerms, at: 2001 })).rejects.toBeInstanceOf(ProviderError);
    await expect(declineJob({ signer: h.signer, store: h.store, job: job(), at: 2001 })).rejects.toMatchObject({ status: 409 });
  });

  it('refuses a signer that is not the Job Provider', async () => {
    const h = harness();
    const j = job({ provider: customer });
    await expect(acceptJob({ signer: h.signer, store: h.store, job: j, terms: okTerms, at: 1500 })).rejects.toMatchObject({ status: 403 });
  });

  it('declines on the last second', async () => {
    const h = harness();
    await declineJob({ signer: h.signer, store: h.store, job: job(), at: 2000 });
    expect(h.sent).toEqual([{ fn: 'decline', args: [3n] }]);
  });
});

describe('deliverJob and respondToDispute', () => {
  const accepted = (briefHash: Hex) => job({ status: 'Accepted', acceptBy: null, deliverBy: 5000, briefHash });

  it('stores a Delivery sealed to both inboxes, then sends its hash', async () => {
    const h = harness();
    const brief = await storeBrief(h);
    const j = accepted(brief.hash);
    const r = await deliverJob({ signer: h.signer, store: h.store, job: j, body: 'Here it is.', at: 4000 });
    expect(h.stored).toHaveLength(1);
    expect(h.stored[0].hash).toBe(r.deliveryHash);
    expect(h.stored[0].kind).toBe('delivery');
    expect(h.stored[0].jobId).toBe('3');
    expect(h.stored[0].inboxes).toEqual(inboxes);
    expect(h.sent).toEqual([{ fn: 'deliver', args: [3n, r.deliveryHash] }]);
    const account = privateKeyToAccount(providerKey);
    expect(await account.signMessage({ message: storeMessage(r.deliveryHash) })).toBe(h.stored[0].signature);
    const opened = await openJobDocuments(h.signer, h.store, { ...j, status: 'Delivered', deliveryHash: r.deliveryHash });
    expect(opened.map((d) => [d.label, d.state, d.body])).toEqual([
      ['Brief', 'ok', 'Summarize the paper.'],
      ['Delivery', 'ok', 'Here it is.'],
    ]);
  });

  it('delivers again after a Revision, opening the Revision note', async () => {
    const h = harness();
    const brief = await storeBrief(h);
    const note = await sealDocument({ kind: 'revision', jobId: 3n, customer, provider, body: 'Add the numbers.', inboxes });
    h.docs.set(note.hash, { hash: note.hash, kind: 'revision', jobId: '3', customer, provider, author: 'customer', inboxes, envelopes: note.envelopes, revealed: false, createdAt: '' });
    const j = { ...accepted(brief.hash), revised: true, revisionHash: note.hash };
    const docs = await openJobDocuments(h.signer, h.store, j);
    expect(docs.find((d) => d.label === 'Revision note')).toMatchObject({ state: 'ok', body: 'Add the numbers.' });
    const r = await deliverJob({ signer: h.signer, store: h.store, job: j, body: 'Second try.', at: 4000 });
    expect(h.sent).toEqual([{ fn: 'deliver', args: [3n, r.deliveryHash] }]);
  });

  it('stores nothing after the deadline or for an empty body', async () => {
    const h = harness();
    const brief = await storeBrief(h);
    const j = accepted(brief.hash);
    await expect(deliverJob({ signer: h.signer, store: h.store, job: j, body: 'x', at: 5001 })).rejects.toMatchObject({ status: 409 });
    await expect(deliverJob({ signer: h.signer, store: h.store, job: j, body: '  ', at: 4000 })).rejects.toMatchObject({ status: 400 });
    expect(h.stored).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  it('cannot seal without the stored brief', async () => {
    const h = harness();
    await expect(deliverJob({ signer: h.signer, store: h.store, job: accepted(hash(1)), body: 'x', at: 4000 })).rejects.toMatchObject({ status: 409 });
    expect(h.sent).toEqual([]);
  });

  it('answers a Dispute inside its window', async () => {
    const h = harness();
    const brief = await storeBrief(h);
    const j = job({ status: 'Disputed', acceptBy: null, respondBy: 8000, briefHash: brief.hash });
    const r = await respondToDispute({ signer: h.signer, store: h.store, job: j, body: 'The brief was met.', at: 8000 });
    expect(h.sent).toEqual([{ fn: 'respond', args: [3n, r.responseHash] }]);
    await expect(respondToDispute({ signer: h.signer, store: h.store, job: j, body: 'late', at: 8001 })).rejects.toMatchObject({ status: 409 });
  });
});

describe('viewJob', () => {
  it('gathers terms, actions at the given chain time and opened documents', async () => {
    const h = harness();
    const brief = await storeBrief(h);
    const j = job({ briefHash: brief.hash });
    const v = await viewJob({ signer: h.signer, store: h.store, job: j, services: [service()], format: usdc, at: 1500 });
    expect(v.terms.ok).toBe(true);
    expect(v.actions.map((a) => a.action)).toEqual(['accept', 'decline']);
    expect(v.documents[0]).toMatchObject({ label: 'Brief', state: 'ok' });
    expect((await viewJob({ signer: h.signer, store: h.store, job: j, services: [service()], format: usdc, at: 2001 })).actions).toEqual([]);
  });

  it('opens a Dispute statement', async () => {
    const h = harness();
    const brief = await storeBrief(h);
    const d = await sealDocument({ kind: 'dispute', jobId: 3n, customer, provider, body: 'Not what I asked.', inboxes });
    h.docs.set(d.hash, { hash: d.hash, kind: 'dispute', jobId: '3', customer, provider, author: 'customer', inboxes, envelopes: d.envelopes, revealed: false, createdAt: '' });
    const v = await viewJob({ signer: h.signer, store: h.store, job: job({ briefHash: brief.hash, status: 'Disputed', acceptBy: null, disputeHash: d.hash, respondBy: 9000 }), services: [service()], format: usdc, at: 100 });
    expect(v.documents.find((x) => x.label === 'Dispute statement')).toMatchObject({ state: 'ok', body: 'Not what I asked.' });
  });
});
