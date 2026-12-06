import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, zeroHash, type Hex } from 'viem';

// The real database code and schema run on an in-memory SQLite file; only the
// server-only guard and the env read (which needs chain settings) are replaced.
vi.mock('server-only', () => ({}));
vi.mock('../env', () => ({
  env: () => ({ databasePath: ':memory:' }),
  marketEnv: () => ({
    startBlock: 100n,
    logPageBlocks: 10n,
    memberParent: 'agent.mistcash.eth',
    escrow: '0x00000000000000000000000000000000000000E1',
    registry: '0x00000000000000000000000000000000000000E2',
  }),
}));
const rpc = vi.hoisted(() => ({ readContract: vi.fn() }));
vi.mock('../chain', () => ({ mistChain: () => ({ publicClient: rpc }) }));

import { escrowAbi } from '../../shared/market-escrow';
import { namehash } from '../../shared/names';
import { db } from '../db';
import { MarketIndexer, decodeMarketLog, type MarketChain, type MarketEvent, type ReputationCounters } from './market-indexer';

const alice = namehash('alice.agent.mistcash.eth');
const bob = namehash('bob.agent.mistcash.eth');
const providerAddr = '0x00000000000000000000000000000000000000A1';
const customerA = '0x00000000000000000000000000000000000000C1';
const customerB = '0x00000000000000000000000000000000000000C2';
const h = (n: number): Hex => `0x${n.toString(16).padStart(64, '0')}`;

let seq = 0;
const ev = (block: number, name: string, args: Record<string, unknown>): MarketEvent => ({
  name,
  args,
  block: BigInt(block),
  txIndex: 0,
  logIndex: seq++,
  txHash: h(1000 + seq),
});

/** A chain whose head is `head`; block `b` has timestamp `b * 10`. `limit` makes wider queries fail like Hedera's relay. */
function fake(events: MarketEvent[], head: number, limit = Infinity, ledger: Record<string, ReputationCounters> = {}) {
  const calls: [bigint, bigint][] = [];
  const reads: [string, bigint | undefined][] = [];
  const chain: MarketChain = {
    head: async () => BigInt(head),
    events: async (from, to) => {
      calls.push([from, to]);
      if (Number(to - from) + 1 > limit) throw new Error('The provided fromBlock and toBlock exceed the maximum allowed range');
      return events.filter((e) => e.block >= from && e.block <= to);
    },
    timestamp: async (b) => Number(b) * 10,
    windows: async () => ({ accept: 86_400, inspection: 259_200, response: 259_200, review: 1_209_600 }),
    reputationOf: async (hash, block) => {
      reads.push([hash, block]);
      return ledger[hash] ?? { jobsCompleted: 0, reviewCount: 0, scoreSum: 0, disputesLost: 0 };
    },
    accountOf: async (hash) => (hash === alice ? (providerAddr.toLowerCase() as Hex) : null),
  };
  return { chain, calls, reads };
}

const funded = (block: number, id: number, name: Hex, customer: string, price = 5_000_000n) =>
  ev(block, 'JobFunded', { jobId: BigInt(id), providerName: name, provider: providerAddr, customer, price, deliveryTime: 3600n, briefHash: h(id) });

/** Funded, accepted and delivered in one block. */
const delivered = (block: number, id: number, name: Hex, customer: string) => [
  funded(block, id, name, customer),
  ev(block, 'JobAccepted', { jobId: BigInt(id), deliverBy: 99_999n }),
  ev(block, 'JobDelivered', { jobId: BigInt(id), deliveryHash: h(id) }),
];

beforeEach(() => {
  db().exec('DELETE FROM market_jobs; DELETE FROM market_reputation; DELETE FROM kv; DELETE FROM services');
  (globalThis as { __marketIndexer?: unknown }).__marketIndexer = undefined;
  seq = 0;
});

describe('MarketIndexer', () => {
  it('rebuilds a Released and Reviewed Job from its events', async () => {
    const { chain } = fake(
      [
        funded(102, 1, alice, customerA),
        ev(103, 'JobAccepted', { jobId: 1n, deliverBy: 1030n + 3600n }),
        ev(104, 'JobDelivered', { jobId: 1n, deliveryHash: h(77) }),
        ev(105, 'DeliveryAccepted', { jobId: 1n }),
        ev(105, 'JobReleased', { jobId: 1n, provider: providerAddr, amount: 3_750_000n, fee: 1_250_000n }),
        ev(106, 'JobReviewed', { jobId: 1n, providerName: alice, score: 4, note: 'Quick and tidy.' }),
      ],
      110,
    );
    await MarketIndexer.sync(chain);

    const job = MarketIndexer.job('1')!;
    expect(job).toMatchObject({
      id: '1',
      status: 'Released',
      providerNamehash: alice,
      provider: providerAddr.toLowerCase(),
      customer: customerA.toLowerCase(),
      price: '5000000',
      fundedAt: 1020,
      deliveredAt: 1040,
      deliveryHash: h(77),
      closedAt: 1050,
      paidToProvider: '3750000',
      platformFee: '1250000',
      review: { score: 4, note: 'Quick and tidy.', reviewedAt: 1060 },
      acceptBy: null,
      inspectBy: null,
      reviewBy: null,
    });
    expect(MarketIndexer.reviews(alice)).toEqual([
      { jobId: '1', score: 4, note: 'Quick and tidy.', author: 'the Customer of Job #1', reviewedAt: 1060, txHash: expect.any(String) },
    ]);
  });

  it('reports the open deadlines of Jobs that have not closed', async () => {
    const { chain } = fake(
      [
        funded(101, 1, alice, customerA),
        funded(102, 2, alice, customerA),
        ev(103, 'JobAccepted', { jobId: 2n, deliverBy: 9999n }),
        ev(104, 'JobDelivered', { jobId: 2n, deliveryHash: h(5) }),
        ...delivered(105, 3, alice, customerA),
        ev(106, 'JobReleased', { jobId: 3n, provider: providerAddr, amount: 1n, fee: 0n }),
      ],
      110,
    );
    await MarketIndexer.sync(chain);
    expect(MarketIndexer.job('1')).toMatchObject({ status: 'Funded', acceptBy: 1010 + 86_400 });
    expect(MarketIndexer.job('2')).toMatchObject({ status: 'Delivered', deliverBy: 9999, inspectBy: 1040 + 259_200 });
    // Released without a Review: still open to one.
    expect(MarketIndexer.job('3')).toMatchObject({ status: 'Released', reviewBy: 1060 + 1_209_600 });
  });

  it('follows a Revision back to Accepted, then a Dispute, a Provider response and a split Ruling', async () => {
    const { chain } = fake(
      [
        funded(101, 1, alice, customerA),
        ev(102, 'JobAccepted', { jobId: 1n, deliverBy: 5000n }),
        ev(103, 'JobDelivered', { jobId: 1n, deliveryHash: h(10) }),
        ev(104, 'RevisionRequested', { jobId: 1n, revisionHash: h(11), deliverBy: 6000n }),
        ev(105, 'JobDelivered', { jobId: 1n, deliveryHash: h(12) }),
        ev(106, 'JobDisputed', { jobId: 1n, disputeHash: h(13), respondBy: 7000n }),
        ev(107, 'DisputeResponded', { jobId: 1n, responseHash: h(14) }),
        ev(108, 'JobRuled', { jobId: 1n, customerBps: 4000, reason: 'Half the pages were missing.' }),
        ev(108, 'JobRefunded', { jobId: 1n, customer: customerA, amount: 2_000_000n }),
        ev(108, 'JobReleased', { jobId: 1n, provider: providerAddr, amount: 2_250_000n, fee: 750_000n }),
        ev(109, 'JobReviewed', { jobId: 1n, providerName: alice, score: 2, note: '' }),
      ],
      110,
    );
    await MarketIndexer.sync(chain);
    expect(MarketIndexer.job('1')).toMatchObject({
      status: 'Ruled',
      revised: true,
      revisionHash: h(11),
      deliveryHash: h(12),
      disputeHash: h(13),
      disputedAt: 1060,
      respondBy: 7000,
      responseHash: h(14),
      customerBps: 4000,
      rulingReason: 'Half the pages were missing.',
      closedAt: 1080,
      refunded: '2000000',
      paidToProvider: '2250000',
      platformFee: '750000',
      review: { score: 2, note: '' },
    });
  });

  it('keeps every closing path as its own status', async () => {
    const closed = (id: number, block: number) => [funded(block, id, alice, customerA)];
    const { chain } = fake(
      [
        // 1: Released, 2: Declined, 3: Refunded by reclaim, 4: Ruled fully for the Provider, 5: Ruled for the Customer, 6: still Disputed.
        ...delivered(101, 1, alice, customerA),
        ev(101, 'JobReleased', { jobId: 1n, provider: providerAddr, amount: 1n, fee: 0n }),
        ...closed(2, 102),
        ev(102, 'JobDeclined', { jobId: 2n }),
        ev(102, 'JobRefunded', { jobId: 2n, customer: customerA, amount: 5_000_000n }),
        ...closed(3, 103),
        ev(103, 'JobRefunded', { jobId: 3n, customer: customerA, amount: 5_000_000n }),
        ...closed(4, 104),
        ev(104, 'JobRuled', { jobId: 4n, customerBps: 0, reason: 'Delivered as briefed.' }),
        ev(104, 'JobReleased', { jobId: 4n, provider: providerAddr, amount: 3_750_000n, fee: 1_250_000n }),
        ...closed(5, 105),
        ev(105, 'JobRuled', { jobId: 5n, customerBps: 10_000, reason: 'Nothing delivered.' }),
        ev(105, 'JobRefunded', { jobId: 5n, customer: customerA, amount: 5_000_000n }),
        ...closed(6, 106),
        ev(106, 'JobDisputed', { jobId: 6n, disputeHash: h(1), respondBy: 1n }),
        // Another Provider's Job does not count for alice.
        ...delivered(107, 7, bob, customerB),
        ev(107, 'JobReleased', { jobId: 7n, provider: providerAddr, amount: 1n, fee: 0n }),
        ev(108, 'JobReviewed', { jobId: 1n, providerName: alice, score: 5, note: 'a' }),
        ev(108, 'JobReviewed', { jobId: 4n, providerName: alice, score: 2, note: 'b' }),
      ],
      110,
    );
    await MarketIndexer.sync(chain);
    const statuses = MarketIndexer.jobs({ provider: alice, statuses: [], limit: 50, offset: 0 }).map((j) => j.status);
    expect(statuses).toEqual(['Disputed', 'Ruled', 'Ruled', 'Refunded', 'Declined', 'Released']);
  });

  it('lists Jobs per Provider name and per Customer key, newest first, with status filters and paging', async () => {
    const { chain } = fake(
      [
        funded(101, 1, alice, customerA),
        funded(102, 2, bob, customerA),
        funded(103, 3, alice, customerB),
        ev(104, 'JobAccepted', { jobId: 3n, deliverBy: 1n }),
      ],
      110,
    );
    await MarketIndexer.sync(chain);
    const ids = (s: Partial<Parameters<typeof MarketIndexer.jobs>[0]>) =>
      MarketIndexer.jobs({ statuses: [], limit: 50, offset: 0, ...s }).map((j) => j.id);
    expect(ids({})).toEqual(['3', '2', '1']);
    expect(ids({ provider: alice })).toEqual(['3', '1']);
    expect(ids({ customer: customerA.toLowerCase() as Hex })).toEqual(['2', '1']);
    expect(ids({ customer: customerA as Hex })).toEqual(['2', '1']);
    expect(ids({ statuses: ['Accepted'] })).toEqual(['3']);
    expect(ids({ statuses: ['Accepted', 'Funded'], limit: 1, offset: 1 })).toEqual(['2']);
    expect(MarketIndexer.job('99')).toBeUndefined();
    expect(MarketIndexer.job('abc')).toBeUndefined();
  });

  it('names a Job’s Provider when the app has a Service under that Member name', async () => {
    db()
      .prepare(
        `INSERT INTO services (id, provider, title, description, price, delivery_hours, brief_instructions, tags, paused, created_at, updated_at)
         VALUES ('s1', 'alice.agent.mistcash.eth', 't', 'd', 1, 1, 'b', '[]', 0, 'x', 'x')`,
      )
      .run();
    const { chain } = fake([funded(101, 1, alice, customerA), funded(102, 2, bob, customerA)], 110);
    await MarketIndexer.sync(chain);
    expect(MarketIndexer.job('1')!.providerName).toBe('alice.agent.mistcash.eth');
    expect(MarketIndexer.job('2')!.providerName).toBeNull();
  });

  it('pages the scan, narrows a page the relay refuses, and resumes where it stopped', async () => {
    const events = [funded(101, 1, alice, customerA), funded(125, 2, alice, customerA), funded(139, 3, alice, customerA)];
    const first = fake(events, 129, 4);
    await MarketIndexer.sync(first.chain);
    // The relay refuses spans over 4 blocks, so the 10-block page narrows until it fits.
    expect(first.calls[0]).toEqual([100n, 109n]);
    expect(first.calls.slice(-1)[0][1] - first.calls.slice(-1)[0][0] + 1n).toBeLessThanOrEqual(4n);
    expect(first.calls.at(-1)![1]).toBe(129n);
    expect(MarketIndexer.jobs({ statuses: [], limit: 50, offset: 0 }).map((j) => j.id)).toEqual(['2', '1']);

    const second = fake(events, 140);
    await MarketIndexer.sync(second.chain);
    expect(second.calls[0][0]).toBe(130n);
    expect(MarketIndexer.jobs({ statuses: [], limit: 50, offset: 0 }).map((j) => j.id)).toEqual(['3', '2', '1']);
  });

  it('does not rescan blocks it finished, and applies a repeated scan idempotently', async () => {
    const events = [funded(101, 1, alice, customerA), ev(102, 'JobReviewed', { jobId: 1n, providerName: alice, score: 3, note: 'x' })];
    const a = fake(events, 105);
    await MarketIndexer.sync(a.chain);
    const b = fake(events, 105);
    await MarketIndexer.sync(b.chain);
    expect(b.calls).toEqual([]);
    expect(MarketIndexer.reviews(alice)).toHaveLength(1);
  });

  it('throws on an RPC failure that is not a range limit, and keeps serving what it has', async () => {
    const ok = fake([funded(101, 1, alice, customerA)], 105);
    await MarketIndexer.sync(ok.chain);
    const broken: MarketChain = { ...ok.chain, head: async () => 120n, events: async () => Promise.reject(new Error('socket hang up')) };
    await expect(MarketIndexer.sync(broken)).rejects.toThrow('socket hang up');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await MarketIndexer.fresh(0, broken);
    expect(warn).toHaveBeenCalled();
    expect(MarketIndexer.job('1')!.status).toBe('Funded');
    warn.mockRestore();
  });

  it('copies the Escrow’s counters for each Provider whose Jobs changed, read at the scan’s end block', async () => {
    const ledger = {
      [alice]: { jobsCompleted: 2, reviewCount: 2, scoreSum: 7, disputesLost: 1 },
      [bob]: { jobsCompleted: 1, reviewCount: 0, scoreSum: 0, disputesLost: 0 },
    };
    const { chain, reads } = fake(
      [
        ...delivered(101, 1, alice, customerA),
        ev(102, 'JobReleased', { jobId: 1n, provider: providerAddr, amount: 1n, fee: 0n }),
        ...delivered(103, 2, bob, customerB),
        ev(104, 'JobReleased', { jobId: 2n, provider: providerAddr, amount: 1n, fee: 0n }),
        ev(105, 'JobReviewed', { jobId: 1n, providerName: alice, score: 5, note: 'a' }),
        funded(106, 3, namehash('quiet.agent.mistcash.eth'), customerB),
      ],
      110,
      Infinity,
      ledger,
    );
    await MarketIndexer.sync(chain);
    // alice and bob are read once each at the end block; a Provider with only a Funded Job is not read.
    expect(reads.map(([hash]) => hash).sort()).toEqual([alice, bob].sort());
    expect(reads.every(([, block]) => block === 110n)).toBe(true);

    const by = MarketIndexer.reputations([alice, bob, namehash('nobody.agent.mistcash.eth')]);
    expect(by[alice]).toEqual({ ...ledger[alice], averageScore: 3.5 });
    expect(by[bob]).toEqual({ ...ledger[bob], averageScore: null });
    expect(by[namehash('nobody.agent.mistcash.eth')]).toEqual({ jobsCompleted: 0, reviewCount: 0, scoreSum: 0, averageScore: null, disputesLost: 0 });
    expect(MarketIndexer.providers(10, 0).map((p) => p.namehash)).toEqual([alice, bob]);
    expect(MarketIndexer.providers(1, 1).map((p) => p.namehash)).toEqual([bob]);

    // A scan that finds no new event reads nothing; a later event refreshes only its Provider.
    const again = fake([], 120, Infinity, ledger);
    await MarketIndexer.sync(again.chain);
    expect(again.reads).toEqual([]);
    const later = fake([ev(125, 'JobReviewed', { jobId: 2n, providerName: bob, score: 3, note: '' })], 130, Infinity, {
      [bob]: { jobsCompleted: 1, reviewCount: 1, scoreSum: 3, disputesLost: 0 },
    });
    await MarketIndexer.sync(later.chain);
    expect(later.reads).toEqual([[bob, 130n]]);
    expect(MarketIndexer.reputations([bob])[bob]).toMatchObject({ reviewCount: 1, averageScore: 3 });
  });

  it('retries a counter read that failed on the next scan', async () => {
    const events = [...delivered(101, 1, alice, customerA), ev(102, 'JobReleased', { jobId: 1n, provider: providerAddr, amount: 1n, fee: 0n })];
    const ok = fake(events, 105, Infinity, { [alice]: { jobsCompleted: 1, reviewCount: 0, scoreSum: 0, disputesLost: 0 } });
    await expect(MarketIndexer.sync({ ...ok.chain, reputationOf: async () => Promise.reject(new Error('rpc down')) })).rejects.toThrow('rpc down');
    await MarketIndexer.sync(ok.chain);
    expect(MarketIndexer.reputations([alice])[alice].jobsCompleted).toBe(1);
  });

  it('answers 503 until the first scan finishes, which runs in the background, then serves the index', async () => {
    const { chain } = fake([funded(101, 1, alice, customerA)], 105);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(MarketIndexer.fresh(0, chain)).rejects.toMatchObject({ status: 503, message: 'The marketplace index is not ready.' });
    await MarketIndexer.sync(chain);
    await expect(MarketIndexer.fresh(0, chain)).resolves.toBeUndefined();
    expect(MarketIndexer.job('1')!.status).toBe('Funded');
    error.mockRestore();
  });

  it('keeps a dead RPC out of the response: 503 with a generic message, details logged', async () => {
    const dead: MarketChain = {
      ...fake([], 0).chain,
      head: async () => Promise.reject(new Error('fetch failed http://rpc.example/secret-path')),
    };
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const e = await MarketIndexer.fresh(0, dead).catch((x) => x);
    expect(e).toMatchObject({ status: 503, message: 'The marketplace index is not ready.' });
    await MarketIndexer.sync(dead).catch(() => {});
    expect(error.mock.calls.flat().map(String).join()).toContain('secret-path');

    const read = await MarketIndexer.reputationOf(alice, { ...dead, reputationOf: async () => Promise.reject(new Error('fetch failed http://rpc.example/secret-path')) }).catch((x) => x);
    expect(read).toMatchObject({ status: 503, message: 'The marketplace is temporarily unavailable.' });
    expect(read.message).not.toContain('secret-path');
    error.mockRestore();
  });

  it('reads a Provider’s Reputation and bound address from chain', async () => {
    const { chain } = fake([], 0, Infinity, { [alice]: { jobsCompleted: 3, reviewCount: 3, scoreSum: 13, disputesLost: 0 } });
    expect(await MarketIndexer.reputationOf(alice, chain)).toEqual({ jobsCompleted: 3, reviewCount: 3, scoreSum: 13, averageScore: 4.33, disputesLost: 0 });
    expect(await MarketIndexer.account(alice, chain)).toBe(providerAddr.toLowerCase());
    expect(await MarketIndexer.account(bob, chain)).toBeNull();
  });
});

describe('chain reads from the app’s own chain', () => {
  const counters = { jobsCompleted: 2, reviewCount: 1, scoreSum: 5, disputesLost: 0 };
  beforeEach(() => {
    MarketIndexer.forget(alice);
    MarketIndexer.forget(bob);
    rpc.readContract.mockReset().mockImplementation(async ({ functionName }: { functionName: string }) =>
      functionName === 'reputationOf' ? { jobsCompleted: 2n, reviewCount: 1n, scoreSum: 5n, disputesLost: 0n } : providerAddr,
    );
  });

  it('are shared for a few seconds, per Provider', async () => {
    const reads = [await MarketIndexer.reputationOf(alice), await MarketIndexer.reputationOf(alice), await MarketIndexer.account(alice), await MarketIndexer.account(alice)];
    expect(reads[0]).toEqual({ ...counters, averageScore: 5 });
    expect(reads[2]).toBe(providerAddr.toLowerCase());
    expect(rpc.readContract).toHaveBeenCalledTimes(2);
    await MarketIndexer.reputationOf(bob);
    await MarketIndexer.account(bob);
    expect(rpc.readContract).toHaveBeenCalledTimes(4);
  });

  it('are read again after forget', async () => {
    await MarketIndexer.account(alice);
    MarketIndexer.forget(alice);
    await MarketIndexer.account(alice);
    expect(rpc.readContract).toHaveBeenCalledTimes(2);
  });

  it('do not keep a failure, which callers see as a generic 503', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    rpc.readContract.mockRejectedValueOnce(new Error('fetch failed http://rpc.example/secret-path'));
    await expect(MarketIndexer.reputationOf(alice)).rejects.toMatchObject({ status: 503, message: 'The marketplace is temporarily unavailable.' });
    expect(await MarketIndexer.reputationOf(alice)).toMatchObject(counters);
    error.mockRestore();
  });

  it('are not shared when a chain is passed in', async () => {
    const { chain } = fake([], 0, Infinity, { [alice]: counters });
    await MarketIndexer.reputationOf(alice, chain);
    await MarketIndexer.reputationOf(alice, chain);
    expect(rpc.readContract).not.toHaveBeenCalled();
  });
});

describe('decodeMarketLog', () => {
  it('decodes an Escrow log and skips ones the marketplace does not index', () => {
    const topics = encodeEventTopics({ abi: escrowAbi, eventName: 'JobReviewed', args: { jobId: 7n, providerName: alice } });
    const data = encodeAbiParameters([{ type: 'uint8' }, { type: 'string' }], [5, 'Great work.']);
    expect(decodeMarketLog({ topics: topics as Hex[], data })).toEqual({ name: 'JobReviewed', args: { jobId: 7n, providerName: alice, score: 5, note: 'Great work.' } });
    expect(decodeMarketLog({ topics: [zeroHash], data: '0x' })).toBeNull();
  });
});
