import { describe, expect, it } from 'vitest';
import type { JobView } from '@/lib/shared/market-jobs';
import { agentTotals, customerSummary, customerTodo, providerTodo, lowGas, providerFigures, providerJobs, recentPayments, refundsHeld, singleFlight } from './overview';

const HASH = `0x${'11'.repeat(32)}` as const;
const ADDR = `0x${'22'.repeat(20)}` as const;

const job = (over: Partial<JobView>): JobView => ({
  id: '1',
  status: 'Funded',
  providerName: 'alice.agent.mistcash.eth',
  providerNamehash: HASH,
  provider: ADDR,
  customer: ADDR,
  price: '1000000',
  deliveryTime: 3600,
  briefHash: HASH,
  fundedAt: 0,
  acceptBy: null,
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
  fundTxHash: HASH,
  ...over,
});

describe('agentTotals', () => {
  it('adds balances, spending and limits across Agents', () => {
    const total = agentTotals(
      [
        { balanceUsdc: '12.5', balanceNative: '1.25', spentToday: 1_500_000, dailyLimit: 5_000_000, maxPerTx: 1_000_000 },
        { balanceUsdc: '0.25', balanceNative: '0.0005', spentToday: 0, dailyLimit: 2_000_000, maxPerTx: 500_000 },
      ],
      6,
    );
    expect(total).toEqual({ count: 2, usdc: 12_750_000n, native: 1_250_500_000_000_000_000n, spentToday: 1_500_000n, dailyLimit: 7_000_000n });
  });

  it('is zero without Agents', () => {
    expect(agentTotals([], 6)).toEqual({ count: 0, usdc: 0n, native: 0n, spentToday: 0n, dailyLimit: 0n });
  });
});

describe('customerSummary', () => {
  const now = 1000;
  it('counts Jobs by status in the Escrow order and finds the ones waiting on the Customer', () => {
    const s = customerSummary(
      [
        job({ id: '1', status: 'Released', reviewBy: now, review: null }),
        job({ id: '2', status: 'Released', reviewBy: now, review: { score: 5, note: '', reviewedAt: 1, txHash: HASH } }),
        job({ id: '3', status: 'Delivered', inspectBy: now }),
        job({ id: '4', status: 'Delivered', inspectBy: now - 1 }),
        job({ id: '5', status: 'Funded', acceptBy: now - 1 }),
        job({ id: '6', status: 'Funded', acceptBy: now }),
        job({ id: '7', status: 'Ruled', reviewBy: now - 1 }),
      ],
      now,
    );
    expect(s.byStatus).toEqual([
      { status: 'Funded', count: 2 },
      { status: 'Delivered', count: 2 },
      { status: 'Released', count: 2 },
      { status: 'Ruled', count: 1 },
    ]);
    expect(s.inspect).toBe(1);
    expect(s.review).toBe(1);
    expect(s.reclaim).toBe(1);
  });
});

describe('customerTodo', () => {
  const now = 1000;
  it('names each Job waiting on the Customer: Deliveries, then Reviews, then reclaims', () => {
    const jobs = [
      job({ id: '1', status: 'Released', reviewBy: now, review: null }),
      job({ id: '2', status: 'Delivered', inspectBy: now }),
      job({ id: '3', status: 'Funded', acceptBy: now - 1 }),
      job({ id: '4', status: 'Delivered', inspectBy: now }),
      job({ id: '5', status: 'Released', reviewBy: now, review: { score: 5, note: '', reviewedAt: 1, txHash: HASH } }),
    ];
    expect(customerTodo(jobs, now)).toEqual([
      { id: '2', action: 'accept' },
      { id: '4', action: 'accept' },
      { id: '1', action: 'review' },
      { id: '3', action: 'reclaim' },
    ]);
  });
});

describe('providerTodo', () => {
  const now = 1000;
  it('names each Job waiting on the Provider: Disputes, then Jobs to accept, then Jobs to deliver', () => {
    const jobs = [
      job({ id: '1', status: 'Funded', acceptBy: now }),
      job({ id: '2', status: 'Accepted', deliverBy: now }),
      job({ id: '3', status: 'Disputed', respondBy: now, responseHash: null }),
      job({ id: '4', status: 'Disputed', respondBy: now, responseHash: HASH }),
      job({ id: '5', status: 'Funded', acceptBy: now - 1 }),
    ];
    expect(providerTodo(jobs, now)).toEqual([
      { id: '3', action: 'respond' },
      { id: '1', action: 'accept' },
      { id: '2', action: 'deliver' },
    ]);
  });
});

describe('providerFigures', () => {
  const now = 1000;
  it('sums what Released and Ruled Jobs paid the Provider and counts Jobs with a Provider action', () => {
    const f = providerFigures(
      [
        job({ id: '1', status: 'Released', paidToProvider: '750000' }),
        job({ id: '2', status: 'Ruled', paidToProvider: '250000' }),
        job({ id: '3', status: 'Refunded', refunded: '1000000' }),
        job({ id: '4', status: 'Funded', acceptBy: now }),
        job({ id: '5', status: 'Funded', acceptBy: now - 1 }),
        job({ id: '6', status: 'Accepted', deliverBy: now }),
        job({ id: '7', status: 'Disputed', respondBy: now, responseHash: null }),
        job({ id: '8', status: 'Disputed', respondBy: now, responseHash: HASH }),
      ],
      now,
    );
    expect(f).toEqual({ earned: 1_000_000n, toAccept: 1, toDeliver: 1, toRespond: 1 });
  });
});

describe('providerJobs', () => {
  it('reads every page of the Jobs API', async () => {
    const all = Array.from({ length: 450 }, (_, i) => job({ id: String(i) }));
    const paths: string[] = [];
    const api = async <T,>(path: string) => {
      paths.push(path);
      const q = new URL(path, 'http://x').searchParams;
      const offset = Number(q.get('offset'));
      return { jobs: all.slice(offset, offset + Number(q.get('limit'))) } as T;
    };
    expect(await providerJobs(api, 'alice.agent.mistcash.eth')).toHaveLength(450);
    expect(paths).toHaveLength(3);
    expect(paths[0]).toContain('provider=alice.agent.mistcash.eth');
  });
});

describe('lowGas', () => {
  it('counts Agents under half the starting gas', () => {
    expect(lowGas([{ balanceNative: '0.4' }, { balanceNative: '1' }, { balanceNative: '0.5' }], '1')).toBe(1);
  });
});

describe('recentPayments', () => {
  const log = (id: number, created_at: string) => ({ id, created_at });
  const wallets = [
    { name: 'a', ensSubname: 'a.agent.mistcash.eth', logs: [log(3, '2026-01-03T00:00:00Z'), log(1, '2026-01-01T00:00:00Z')] },
    { name: 'b', ensSubname: null, logs: [log(2, '2026-01-02T00:00:00Z')] },
  ];

  it('merges every wallet payment, newest first, under its Member name or name', () => {
    expect(recentPayments(wallets).map((p) => [p.wallet, p.log.id])).toEqual([
      ['a.agent.mistcash.eth', 3],
      ['b', 2],
      ['a.agent.mistcash.eth', 1],
    ]);
  });

  it('keeps only the newest `limit`', () => {
    expect(recentPayments(wallets, 2).map((p) => p.log.id)).toEqual([3, 2]);
    expect(recentPayments([])).toEqual([]);
  });
});

describe('refundsHeld', () => {
  it('counts each Customer key once and only those holding tokens', () => {
    const r = refundsHeld([
      { key: { index: 0 }, usdc: 1_000_000n },
      { key: { index: 0 }, usdc: 1_000_000n },
      { key: { index: 1 }, usdc: 0n },
      { key: { index: 2 }, usdc: 250_000n },
    ]);
    expect(r).toEqual({ keys: 2, usdc: 1_250_000n });
  });
});

describe('singleFlight', () => {
  const gate = () => {
    let open!: () => void;
    const opened = new Promise<void>((r) => (open = r));
    return { opened, open };
  };

  it('drops a call made while a load is running', async () => {
    const g = gate();
    let started = 0;
    const run = singleFlight(async () => {
      started++;
      await g.opened;
    });
    const first = run();
    await run();
    await run();
    expect(started).toBe(1);
    g.open();
    await first;
    await run();
    expect(started).toBe(2);
  });

  it('runs one more load after the running one when asked to queue', async () => {
    const g = gate();
    let started = 0;
    const run = singleFlight(async () => {
      started++;
      await g.opened;
    });
    const first = run();
    await run(true);
    await run(true);
    expect(started).toBe(1);
    g.open();
    await first;
    expect(started).toBe(2);
  });
});
