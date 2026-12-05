// MarketIndexer: Jobs, state changes, Reviews and Rulings rebuilt from the
// MarketEscrow's events, and Member bindings from the MemberRegistry's, into
// the app database. Reputation is derived from the indexed Jobs and equals the
// Escrow's `reputationOf` counters. The scan resumes from the last block it
// finished, in pages that stay inside the JSON-RPC relay's range limit.
import 'server-only';
import { decodeEventLog, type Hex } from 'viem';
import { MARKET_ABI } from '../../shared/market-abi';
import {
  reputationView,
  reviewAuthor,
  type JobSearch,
  type JobStatus,
  type JobView,
  type ReputationView,
  type ReviewView,
} from '../../shared/market-jobs';
import { namehash } from '../../shared/names';
import { db, type MarketJobRow } from '../db';
import { marketEnv } from '../env';

/** One decoded Escrow or Registry event, in chain order. */
export interface MarketEvent {
  name: string;
  args: Record<string, unknown>;
  block: bigint;
  txIndex: number;
  logIndex: number;
  txHash: Hex;
}

export interface MarketWindows {
  accept: number;
  inspection: number;
  response: number;
  review: number;
}

/** What the indexer reads from the chain. */
export interface MarketChain {
  head(): Promise<bigint>;
  /** Escrow and Registry events from `from` to `to`, both included. */
  events(from: bigint, to: bigint): Promise<MarketEvent[]>;
  /** Unix seconds of a block. */
  timestamp(block: bigint): Promise<number>;
  windows(): Promise<MarketWindows>;
}

/** The decoded event a log carries, or null for a log the marketplace does not index (such as `OwnershipTransferred`). */
export function decodeMarketLog(log: { data: Hex; topics: readonly Hex[] }): { name: string; args: Record<string, unknown> } | null {
  try {
    const e = decodeEventLog({ abi: MARKET_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
    return { name: e.eventName, args: (e.args ?? {}) as Record<string, unknown> };
  } catch {
    return null;
  }
}

/** The deployed contracts on the app's chain. */
export function onChain(): MarketChain {
  const { escrow, registry } = marketEnv();
  return {
    async head() {
      const { mistChain } = await import('../chain');
      return mistChain().publicClient.getBlockNumber();
    },
    async events(from, to) {
      const { mistChain } = await import('../chain');
      const logs = await mistChain().publicClient.getLogs({ address: [escrow, registry], fromBlock: from, toBlock: to });
      return logs.flatMap((l) => {
        const e = decodeMarketLog(l);
        return e ? [{ ...e, block: l.blockNumber, txIndex: l.transactionIndex, logIndex: l.logIndex, txHash: l.transactionHash }] : [];
      });
    },
    async timestamp(block) {
      const { mistChain } = await import('../chain');
      return Number((await mistChain().publicClient.getBlock({ blockNumber: block })).timestamp);
    },
    async windows() {
      const { mistChain } = await import('../chain');
      const read = async (functionName: 'acceptWindow' | 'inspectionWindow' | 'responseWindow' | 'REVIEW_WINDOW') =>
        Number(await mistChain().publicClient.readContract({ address: escrow, abi: MARKET_ABI, functionName }));
      const [accept, inspection, response, review] = await Promise.all([
        read('acceptWindow'),
        read('inspectionWindow'),
        read('responseWindow'),
        read('REVIEW_WINDOW'),
      ]);
      return { accept, inspection, response, review };
    },
  };
}

const CURSOR = 'market_indexed_block';
const WINDOWS = 'market_windows';
const kvGet = (key: string) => (db().prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined)?.value;
const kvSet = (key: string, value: string) =>
  db().prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);

const lower = (v: unknown) => String(v).toLowerCase();
const num = (v: unknown) => Number(v);

/** Applies one event to the Jobs it concerns. `at` is its block's unix time. */
function apply(e: MarketEvent, at: number) {
  const d = db();
  const a = e.args;
  if (e.name === 'MemberBound') {
    d.prepare(
      `INSERT INTO market_members (namehash, account, bound_block) VALUES (?, ?, ?)
       ON CONFLICT(namehash) DO UPDATE SET account = excluded.account, bound_block = excluded.bound_block`,
    ).run(lower(a.namehash), lower(a.account), Number(e.block));
    return;
  }
  const id = num(a.jobId);
  const set = (sql: string, ...args: (string | number | null)[]) => d.prepare(`UPDATE market_jobs SET ${sql} WHERE id = ?`).run(...args, id);
  const status = () => (d.prepare('SELECT status FROM market_jobs WHERE id = ?').get(id) as { status: string } | undefined)?.status;
  switch (e.name) {
    case 'JobFunded':
      d.prepare(
        `INSERT OR REPLACE INTO market_jobs (id, status, provider_name, provider, customer, price, delivery_time, brief_hash, funded_at, fund_tx)
         VALUES (?, 'Funded', ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, lower(a.providerName), lower(a.provider), lower(a.customer), String(a.price), num(a.deliveryTime), lower(a.briefHash), at, e.txHash);
      break;
    case 'JobAccepted':
      set("status = 'Accepted', deliver_by = ?", num(a.deliverBy));
      break;
    case 'JobDeclined':
      set("status = 'Declined', closed_at = ?", at);
      break;
    case 'JobRefunded':
      // Declines and Rulings emit this after their own event; a reclaim emits only this.
      if (status() === 'Funded' || status() === 'Accepted') set("status = 'Refunded', closed_at = ?, refunded = ?", at, String(a.amount));
      else set('refunded = ?', String(a.amount));
      break;
    case 'JobDelivered':
      set("status = 'Delivered', delivered_at = ?, delivery_hash = ?", at, lower(a.deliveryHash));
      break;
    case 'RevisionRequested':
      set("status = 'Accepted', revised = 1, revision_hash = ?, deliver_by = ?", lower(a.revisionHash), num(a.deliverBy));
      break;
    case 'JobReleased':
      // A Ruling pays the Provider through the same event; it sets Ruled first.
      if (status() === 'Delivered') set("status = 'Released', closed_at = ?, paid_to_provider = ?, platform_fee = ?", at, String(a.amount), String(a.fee));
      else set('paid_to_provider = ?, platform_fee = ?', String(a.amount), String(a.fee));
      break;
    case 'JobDisputed':
      set("status = 'Disputed', disputed_at = ?, dispute_hash = ?, respond_by = ?", at, lower(a.disputeHash), num(a.respondBy));
      break;
    case 'DisputeResponded':
      set('response_hash = ?', lower(a.responseHash));
      break;
    case 'JobRuled':
      set("status = 'Ruled', customer_bps = ?, ruling_reason = ?, closed_at = ?", num(a.customerBps), String(a.reason), at);
      break;
    case 'JobReviewed':
      set('score = ?, review_note = ?, reviewed_at = ?, review_tx = ?', num(a.score), String(a.note), at, e.txHash);
      break;
    // DeliveryAccepted precedes the JobReleased that closes the Job.
  }
}

const RANGE_ERROR = /range|exceed|limit|too many|duration|timestamps/i;

interface State {
  running?: Promise<void>;
  lastSync: number;
}
const g = globalThis as { __marketIndexer?: State };
const state = (): State => (g.__marketIndexer ??= { lastSync: 0 });

/** Reads new blocks until the head. Resumes from the last finished block. */
async function scan(chain: MarketChain) {
  const { startBlock, logPageBlocks } = marketEnv();
  const done = kvGet(CURSOR);
  let next = done === undefined ? startBlock : BigInt(done) + 1n;
  if (!kvGet(WINDOWS)) kvSet(WINDOWS, JSON.stringify(await chain.windows()));
  const head = await chain.head();
  let page = logPageBlocks;
  const stamps = new Map<bigint, number>();
  while (next <= head) {
    let to = next + page - 1n < head ? next + page - 1n : head;
    let events: MarketEvent[];
    try {
      events = await chain.events(next, to);
    } catch (e) {
      if (to > next && RANGE_ERROR.test((e as Error).message ?? '')) {
        page = (to - next + 1n) / 2n || 1n;
        continue;
      }
      throw e;
    }
    events.sort((x, y) => Number(x.block - y.block) || x.txIndex - y.txIndex || x.logIndex - y.logIndex);
    for (const b of new Set(events.map((e) => e.block))) if (!stamps.has(b)) stamps.set(b, await chain.timestamp(b));
    const d = db();
    d.exec('BEGIN');
    try {
      for (const e of events) apply(e, stamps.get(e.block)!);
      kvSet(CURSOR, to.toString());
      d.exec('COMMIT');
    } catch (err) {
      d.exec('ROLLBACK');
      throw err;
    }
    stamps.clear();
    next = to + 1n;
  }
}

const windows = (): MarketWindows => JSON.parse(kvGet(WINDOWS) ?? '{"accept":0,"inspection":0,"response":0,"review":0}') as MarketWindows;

const view = (r: MarketJobRow, names: Map<string, string>, w: MarketWindows): JobView => {
  const status = r.status as JobStatus;
  const closed = status === 'Released' || status === 'Ruled';
  return {
    id: String(r.id),
    status,
    providerName: names.get(r.provider_name) ?? null,
    providerNamehash: r.provider_name as Hex,
    provider: r.provider as Hex,
    customer: r.customer as Hex,
    price: r.price,
    deliveryTime: r.delivery_time,
    briefHash: r.brief_hash as Hex,
    fundedAt: r.funded_at,
    acceptBy: status === 'Funded' ? r.funded_at + w.accept : null,
    deliverBy: r.deliver_by,
    deliveredAt: r.delivered_at,
    deliveryHash: r.delivery_hash as Hex | null,
    revised: r.revised === 1,
    revisionHash: r.revision_hash as Hex | null,
    inspectBy: status === 'Delivered' && r.delivered_at !== null ? r.delivered_at + w.inspection : null,
    disputedAt: r.disputed_at,
    disputeHash: r.dispute_hash as Hex | null,
    respondBy: r.respond_by,
    responseHash: r.response_hash as Hex | null,
    customerBps: r.customer_bps,
    rulingReason: r.ruling_reason,
    closedAt: r.closed_at,
    reviewBy: closed && r.score === null && r.closed_at !== null ? r.closed_at + w.review : null,
    paidToProvider: r.paid_to_provider,
    platformFee: r.platform_fee,
    refunded: r.refunded,
    review:
      r.score === null ? null : { score: r.score, note: r.review_note ?? '', reviewedAt: r.reviewed_at ?? 0, txHash: r.review_tx as Hex },
    fundTxHash: r.fund_tx as Hex,
  };
};

/** Member names the app has Services under, by namehash, so Jobs can show their Provider's name. */
function knownNames(): Map<string, string> {
  const rows = db().prepare('SELECT DISTINCT provider FROM services').all() as unknown as { provider: string }[];
  return new Map(rows.map((r) => [namehash(r.provider).toLowerCase(), r.provider]));
}

export const MarketIndexer = {
  /** Scans to the chain head. Concurrent calls share one scan. */
  sync(chain: MarketChain = onChain()): Promise<void> {
    const s = state();
    return (s.running ??= scan(chain)
      .then(() => {
        s.lastSync = Date.now();
      })
      .finally(() => {
        s.running = undefined;
      }));
  },

  /**
   * Syncs when the last scan is older than `maxAgeMs`. A failed scan keeps
   * serving what is indexed; before the first scan finishes it throws.
   */
  async fresh(maxAgeMs = 3_000, chain?: MarketChain): Promise<void> {
    const s = state();
    if (Date.now() - s.lastSync < maxAgeMs) return;
    try {
      await MarketIndexer.sync(chain);
    } catch (e) {
      if (kvGet(CURSOR) === undefined) throw e;
      console.warn('Market indexer could not reach the chain:', (e as Error).message);
    }
  },

  /** Reputation counters for a Provider's namehash, derived from indexed Jobs. */
  reputation(providerNamehash: Hex): ReputationView {
    const r = db()
      .prepare(
        `SELECT
           COALESCE(SUM(status = 'Released' OR (status = 'Ruled' AND customer_bps = 0)), 0) AS jobsCompleted,
           COALESCE(SUM(status = 'Ruled' AND customer_bps > 0), 0) AS disputesLost,
           COUNT(score) AS reviewCount,
           COALESCE(SUM(score), 0) AS scoreSum
         FROM market_jobs WHERE provider_name = ?`,
      )
      .get(providerNamehash.toLowerCase()) as { jobsCompleted: number; disputesLost: number; reviewCount: number; scoreSum: number };
    return reputationView(r);
  },

  /** The acting address a Member name is bound to in the registry, or null. */
  account(providerNamehash: Hex): Hex | null {
    const r = db().prepare('SELECT account FROM market_members WHERE namehash = ?').get(providerNamehash.toLowerCase()) as
      | { account: string }
      | undefined;
    return (r?.account as Hex | undefined) ?? null;
  },

  /** A Provider's Reviews, newest first. */
  reviews(providerNamehash: Hex, limit = 50, offset = 0): ReviewView[] {
    const rows = db()
      .prepare(
        `SELECT id, score, review_note, reviewed_at, review_tx FROM market_jobs
         WHERE provider_name = ? AND score IS NOT NULL ORDER BY reviewed_at DESC, id DESC LIMIT ? OFFSET ?`,
      )
      .all(providerNamehash.toLowerCase(), limit, offset) as unknown as Pick<MarketJobRow, 'id' | 'score' | 'review_note' | 'reviewed_at' | 'review_tx'>[];
    return rows.map((r) => ({
      jobId: String(r.id),
      score: r.score!,
      note: r.review_note ?? '',
      author: reviewAuthor(r.id),
      reviewedAt: r.reviewed_at ?? 0,
      txHash: r.review_tx as Hex,
    }));
  },

  job(id: string): JobView | undefined {
    if (!/^[1-9][0-9]{0,15}$/.test(id)) return undefined;
    const r = db().prepare('SELECT * FROM market_jobs WHERE id = ?').get(Number(id)) as MarketJobRow | undefined;
    return r && view(r, knownNames(), windows());
  },

  /** Jobs matching the search, newest first. */
  jobs(search: JobSearch): JobView[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (search.provider) {
      where.push('provider_name = ?');
      args.push(search.provider.toLowerCase());
    }
    if (search.customer) {
      where.push('customer = ?');
      args.push(search.customer.toLowerCase());
    }
    if (search.statuses.length) {
      where.push(`status IN (${search.statuses.map(() => '?').join(', ')})`);
      args.push(...search.statuses);
    }
    const sql = `SELECT * FROM market_jobs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ? OFFSET ?`;
    const names = knownNames();
    const w = windows();
    return (db().prepare(sql).all(...args, search.limit, search.offset) as unknown as MarketJobRow[]).map((r) => view(r, names, w));
  },
};
