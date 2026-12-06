// MarketIndexer: Jobs, state changes, Reviews and Rulings rebuilt from the
// MarketEscrow's events into the app database, for listing, filtering and
// ordering. Reputation is the Escrow's own: the app reads `reputationOf` from
// chain, and keeps a copy of it per Provider so Providers can be ordered. The
// scan resumes from the last block it finished, in pages that stay inside the
// JSON-RPC relay's range limit.
import 'server-only';
import { decodeEventLog, type Hex } from 'viem';
import { escrowAbi, registryAbi } from '../../shared/market-escrow';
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
import { cacheOf } from '../cache';
import { db, type MarketJobRow, type MarketReputationRow } from '../db';
import { marketEnv } from '../env';
import { HttpError } from '../http';

/** One decoded Escrow event, in chain order. */
export interface MarketEvent {
  name: string;
  args: Record<string, unknown>;
  block: bigint;
  txIndex: number;
  logIndex: number;
  txHash: Hex;
}

/** The Escrow's `reputationOf` counters. */
export type ReputationCounters = Omit<ReputationView, 'averageScore'>;

export interface MarketWindows {
  accept: number;
  inspection: number;
  response: number;
  review: number;
}

/** What the indexer reads from the chain. */
export interface MarketChain {
  head(): Promise<bigint>;
  /** Escrow events from `from` to `to`, both included. */
  events(from: bigint, to: bigint): Promise<MarketEvent[]>;
  /** Unix seconds of a block. */
  timestamp(block: bigint): Promise<number>;
  windows(): Promise<MarketWindows>;
  /** The Escrow's Reputation counters for a Member name, as of `block` (latest without one). */
  reputationOf(providerNamehash: Hex, block?: bigint): Promise<ReputationCounters>;
  /** The acting address the registry binds a Member name to, or null. */
  accountOf(providerNamehash: Hex): Promise<Hex | null>;
}

/** The decoded event a log carries, or null for a log the marketplace does not index (such as `OwnershipTransferred`). */
export function decodeMarketLog(log: { data: Hex; topics: readonly Hex[] }): { name: string; args: Record<string, unknown> } | null {
  try {
    const e = decodeEventLog({ abi: escrowAbi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
    return { name: e.eventName, args: (e.args ?? {}) as Record<string, unknown> };
  } catch {
    return null;
  }
}

/** The deployed contracts on the app's chain. */
export function onChain(): MarketChain {
  const { escrow, registry } = marketEnv();
  const client = async () => (await import('../chain')).mistChain().publicClient;
  return {
    async head() {
      return (await client()).getBlockNumber();
    },
    async events(from, to) {
      const logs = await (await client()).getLogs({ address: escrow, fromBlock: from, toBlock: to });
      return logs.flatMap((l) => {
        const e = decodeMarketLog(l);
        return e ? [{ ...e, block: l.blockNumber, txIndex: l.transactionIndex, logIndex: l.logIndex, txHash: l.transactionHash }] : [];
      });
    },
    async timestamp(block) {
      return Number((await (await client()).getBlock({ blockNumber: block })).timestamp);
    },
    async windows() {
      const read = async (functionName: 'acceptWindow' | 'inspectionWindow' | 'responseWindow' | 'REVIEW_WINDOW') =>
        Number(await (await client()).readContract({ address: escrow, abi: escrowAbi, functionName }));
      const [accept, inspection, response, review] = await Promise.all([
        read('acceptWindow'),
        read('inspectionWindow'),
        read('responseWindow'),
        read('REVIEW_WINDOW'),
      ]);
      return { accept, inspection, response, review };
    },
    async reputationOf(providerNamehash, block) {
      const c = await (await client()).readContract({
        address: escrow,
        abi: escrowAbi,
        functionName: 'reputationOf',
        args: [providerNamehash],
        blockNumber: block,
      });
      return { jobsCompleted: Number(c.jobsCompleted), reviewCount: Number(c.reviewCount), scoreSum: Number(c.scoreSum), disputesLost: Number(c.disputesLost) };
    },
    async accountOf(providerNamehash) {
      const a = await (await client()).readContract({ address: registry, abi: registryAbi, functionName: 'addressOf', args: [providerNamehash] });
      return /^0x0+$/.test(a) ? null : (a.toLowerCase() as Hex);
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
  // These events change the Escrow's counters for the Job's Provider: read them again after the scan.
  if (e.name === 'JobReleased' || e.name === 'JobRuled' || e.name === 'JobReviewed') {
    const job = d.prepare('SELECT provider_name FROM market_jobs WHERE id = ?').get(id) as { provider_name: string } | undefined;
    if (job) {
      d.prepare(
        'INSERT INTO market_reputation (namehash, stale) VALUES (?, 1) ON CONFLICT(namehash) DO UPDATE SET stale = 1',
      ).run(job.provider_name);
    }
  }
}

/** Runs a chain read for a request; a failure is logged and the caller sees a generic 503. */
export async function chainRead<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (e) {
    console.error('Marketplace chain read failed:', e);
    throw new HttpError(503, 'The marketplace is temporarily unavailable.');
  }
}

/** Chain reads a Provider's page repeats, shared for a few seconds. */
const reputations = cacheOf<ReputationCounters>('market-reputation', 10_000);
const accounts = cacheOf<Hex | null>('market-account', 10_000);

const READY = 'market_index_ready';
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
  await snapshotReputation(chain, head);
  kvSet(READY, '1');
}

/** Copies the Escrow's counters for every Provider whose Jobs changed, as of the scan's end block. */
async function snapshotReputation(chain: MarketChain, block: bigint) {
  const stale = db().prepare('SELECT namehash FROM market_reputation WHERE stale = 1').all() as unknown as { namehash: string }[];
  for (const { namehash: hash } of stale) {
    const c = await chain.reputationOf(hash as Hex, block);
    db()
      .prepare(
        `UPDATE market_reputation SET jobs_completed = ?, review_count = ?, score_sum = ?, disputes_lost = ?, stale = 0 WHERE namehash = ?`,
      )
      .run(c.jobsCompleted, c.reviewCount, c.scoreSum, c.disputesLost, hash);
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
   * Readies the index for a request. The first catch-up runs in the
   * background, and until it finishes requests get a 503. After that, a scan
   * older than `maxAgeMs` runs first; if it fails, what is indexed is served.
   */
  async fresh(maxAgeMs = 3_000, chain?: MarketChain): Promise<void> {
    if (kvGet(READY) !== '1') {
      MarketIndexer.sync(chain).catch((e) => console.error('Market index scan failed:', e));
      throw new HttpError(503, 'The marketplace index is not ready.');
    }
    if (Date.now() - state().lastSync < maxAgeMs) return;
    try {
      await MarketIndexer.sync(chain);
    } catch (e) {
      console.warn('Market indexer could not reach the chain:', (e as Error).message);
    }
  },

  /**
   * The Escrow's Reputation counters for a Provider, read from chain. Reads
   * from the app's own chain are shared for a few seconds.
   */
  async reputationOf(providerNamehash: Hex, chain?: MarketChain): Promise<ReputationView> {
    const read = () => chainRead(() => (chain ?? onChain()).reputationOf(providerNamehash));
    return reputationView(await (chain ? read() : reputations.get(providerNamehash.toLowerCase(), read)));
  },

  /**
   * The acting address the registry binds a Member name to, read from chain.
   * Reads from the app's own chain are shared for a few seconds.
   */
  account(providerNamehash: Hex, chain?: MarketChain): Promise<Hex | null> {
    const read = () => chainRead(() => (chain ?? onChain()).accountOf(providerNamehash));
    return chain ? read() : accounts.get(providerNamehash.toLowerCase(), read);
  },

  /** Drops the cached chain reads for a Provider after the app wrote to its binding. */
  forget(providerNamehash: Hex) {
    reputations.delete(providerNamehash.toLowerCase());
    accounts.delete(providerNamehash.toLowerCase());
  },

  /**
   * The indexer's copy of the Escrow's counters for Providers with closed
   * Jobs. A name not listed has none. Counters are as of the last scan.
   */
  reputations(providerNamehashes: Hex[]): Record<string, ReputationView> {
    const out: Record<string, ReputationView> = {};
    const get = db().prepare('SELECT * FROM market_reputation WHERE namehash = ?');
    for (const h of providerNamehashes) {
      const r = get.get(h.toLowerCase()) as MarketReputationRow | undefined;
      out[h] = reputationView(
        r
          ? { jobsCompleted: r.jobs_completed, reviewCount: r.review_count, scoreSum: r.score_sum, disputesLost: r.disputes_lost }
          : { jobsCompleted: 0, reviewCount: 0, scoreSum: 0, disputesLost: 0 },
      );
    }
    return out;
  },

  /** Providers with closed Jobs, best average score first, then most Jobs completed. */
  providers(limit: number, offset: number): { namehash: Hex; providerName: string | null; reputation: ReputationView }[] {
    const rows = db()
      .prepare(
        `SELECT * FROM market_reputation
         ORDER BY CASE WHEN review_count = 0 THEN -1.0 ELSE 1.0 * score_sum / review_count END DESC, jobs_completed DESC, namehash
         LIMIT ? OFFSET ?`,
      )
      .all(limit, offset) as unknown as MarketReputationRow[];
    const names = knownNames();
    return rows.map((r) => ({
      namehash: r.namehash as Hex,
      providerName: names.get(r.namehash) ?? null,
      reputation: reputationView({
        jobsCompleted: r.jobs_completed,
        reviewCount: r.review_count,
        scoreSum: r.score_sum,
        disputesLost: r.disputes_lost,
      }),
    }));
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
