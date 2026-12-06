import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bytesToHex, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

vi.mock('server-only', () => ({}));
vi.mock('../env', () => ({ env: () => ({ databasePath: ':memory:' }) }));
const jobs = vi.hoisted(() => vi.fn());
vi.mock('./market-indexer', () => ({ MarketIndexer: { jobs } }));

import { db } from '../db';
import { verifyReveal } from '../../shared/market-committee';
import { sealDocument, storeMessage, storeRequest } from '../../shared/market-documents';
import { inboxKeys } from '../../shared/receive';
import { MarketCommittee } from './market-committee';
import { MarketDocuments } from './market-documents';

const customerKey = generatePrivateKey();
const providerKey = generatePrivateKey();
const customer = privateKeyToAccount(customerKey);
const provider = privateKeyToAccount(providerKey);
const inboxes = { customer: bytesToHex(inboxKeys(customerKey).publicKey), provider: bytesToHex(inboxKeys(providerKey).publicKey) };

const zero = `0x${'00'.repeat(32)}` as Hex;
const jobView = (status: string, over: Record<string, unknown>) => ({
  id: '4',
  status,
  customer: customer.address,
  provider: provider.address,
  briefHash: zero,
  revisionHash: null,
  deliveryHash: null,
  responseHash: null,
  ...over,
});

beforeEach(() => {
  db().exec('DELETE FROM job_documents');
  jobs.mockReset();
});

describe('MarketCommittee cases', () => {
  it('lists open Disputes then Rulings, each with the stored documents and what was revealed', async () => {
    const delivery = await sealDocument({ kind: 'delivery', jobId: 4n, customer: customer.address, provider: provider.address, body: 'The work.', inboxes });
    const response = await sealDocument({ kind: 'response', jobId: 4n, customer: customer.address, provider: provider.address, body: 'My side.', inboxes });
    await MarketDocuments.store(storeRequest(delivery, inboxes, await provider.signMessage({ message: storeMessage(delivery.hash) })) as never);
    await MarketDocuments.store(storeRequest(response, inboxes, await provider.signMessage({ message: storeMessage(response.hash) })) as never);
    MarketDocuments.reveal(delivery.hash, delivery.opening);

    const disputed = jobView('Disputed', { deliveryHash: delivery.hash, responseHash: response.hash });
    const ruled = jobView('Ruled', { id: '5', deliveryHash: `0x${'ab'.repeat(32)}` });
    jobs.mockImplementation((s: { statuses: string[] }) => (s.statuses[0] === 'Disputed' ? [disputed] : [ruled]));

    const cases = MarketCommittee.cases();
    expect(jobs.mock.calls.map((c) => c[0].statuses)).toEqual([['Disputed'], ['Ruled']]);
    expect(cases.map((c) => c.job.id)).toEqual(['4', '5']);
    expect(cases[0].documents.map((d) => [d.kind, d.stored, d.opening !== null])).toEqual([
      ['delivery', true, true],
      ['response', true, false],
    ]);
    expect(cases[0].documents[0].opening).toEqual(delivery.opening);
    expect(verifyReveal(cases[0].job as never, cases[0].documents[0], cases[0].documents[0].opening)).toBe('verified');
    // A hash the app never stored has nothing to reveal.
    expect(cases[1].documents).toEqual([{ kind: 'delivery', hash: `0x${'ab'.repeat(32)}`, stored: false, opening: null }]);
  });

  it('returns no openings for Jobs outside Dispute: only Disputed and Ruled Jobs are asked for', async () => {
    const brief = await sealDocument({ kind: 'brief', jobId: 0n, customer: customer.address, provider: provider.address, body: 'A brief.', inboxes });
    await MarketDocuments.store(storeRequest(brief, inboxes, await customer.signMessage({ message: storeMessage(brief.hash) })) as never);
    MarketDocuments.reveal(brief.hash, brief.opening);
    jobs.mockReturnValue([]);
    expect(MarketCommittee.cases()).toEqual([]);
  });
});
