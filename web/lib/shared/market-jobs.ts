// Jobs and Reputation as the marketplace API returns them, and the query
// parsing the routes and the MCP tools share.
import { isAddress, type Hex } from 'viem';
import { namehash, normalizeName, validLabel } from './names';

export const JOB_STATUSES = ['Funded', 'Accepted', 'Declined', 'Refunded', 'Delivered', 'Released', 'Disputed', 'Ruled'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** A Provider's public record: the counters the Escrow wrote (`reputationOf`) and their average score. */
export interface ReputationView {
  jobsCompleted: number;
  reviewCount: number;
  scoreSum: number;
  /** `scoreSum / reviewCount` to two decimals; null before the first Review. */
  averageScore: number | null;
  disputesLost: number;
}

/** A Review as the API returns it. Its author is always "the Customer of Job #n" (ADR 0002). */
export interface ReviewView {
  jobId: string;
  score: number;
  note: string;
  author: string;
  /** Unix seconds. */
  reviewedAt: number;
  txHash: Hex;
}

/** A Job as the Escrow's events built it. Times are unix seconds, amounts token base units. */
export interface JobView {
  id: string;
  status: JobStatus;
  /** The Provider's Member name when the app knows it, else null. */
  providerName: string | null;
  providerNamehash: Hex;
  /** The acting address the Escrow copied into the Job. */
  provider: Hex;
  /** The one-time Customer key. */
  customer: Hex;
  price: string;
  deliveryTime: number;
  briefHash: Hex;
  fundedAt: number;
  /** Last second the Provider can accept or decline; null once the Job left Funded. */
  acceptBy: number | null;
  deliverBy: number | null;
  deliveredAt: number | null;
  deliveryHash: Hex | null;
  revised: boolean;
  revisionHash: Hex | null;
  /** Last second the Customer can accept, revise or dispute the Delivery; null outside Delivered. */
  inspectBy: number | null;
  disputedAt: number | null;
  disputeHash: Hex | null;
  respondBy: number | null;
  responseHash: Hex | null;
  /** The Customer's share of a Ruling, in basis points. */
  customerBps: number | null;
  /** The Committee's public reason for a Ruling. */
  rulingReason: string | null;
  closedAt: number | null;
  /** Last second the Customer can still review; null while open, once reviewed, or for Declined and Refunded Jobs. */
  reviewBy: number | null;
  paidToProvider: string | null;
  platformFee: string | null;
  refunded: string | null;
  review: { score: number; note: string; reviewedAt: number; txHash: Hex } | null;
  fundTxHash: Hex;
}

export const DEFAULT_JOB_LIMIT = 50;
export const MAX_JOB_LIMIT = 200;

/** What `/api/market/jobs` filters by. Newest Jobs come first. */
export interface JobSearch {
  /** Namehash of the Provider's Member name. */
  provider?: Hex;
  /** A Customer key, lowercase. */
  customer?: Hex;
  statuses: JobStatus[];
  limit: number;
  offset: number;
}

/**
 * A Member name as the namehash the Escrow keys Reputation by. Takes a full
 * name (`alice.agent.mistcash.eth`), a label under `parent`, or the namehash.
 */
export function memberNamehash(input: string, parent: string | null): { name: string | null; hash: Hex } | { error: string } {
  const v = input.trim();
  if (/^0x[0-9a-fA-F]{64}$/.test(v)) return { name: null, hash: v.toLowerCase() as Hex };
  const full = v.includes('.') ? normalizeName(v) : parent && validLabel(v.toLowerCase()) ? normalizeName(`${v}.${parent}`) : null;
  if (!full) return { error: 'Name a Member: a full name like alice.agent.mistcash.eth, a label under the Member parent name, or a namehash.' };
  return { name: full, hash: namehash(full) };
}

export const intParam = (v: string | null, label: string, fallback: number, min: number, max: number): number | { error: string } => {
  if (v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) return { error: `${label} is a whole number from ${min} to ${max}.` };
  return n;
};

/** Reads the Jobs list query string: `provider`, `customer`, `status` (comma-separated), `limit`, `offset`. */
export function parseJobSearch(params: URLSearchParams, parent: string | null): { search: JobSearch } | { error: string } {
  const search: JobSearch = { statuses: [], limit: DEFAULT_JOB_LIMIT, offset: 0 };
  const provider = params.get('provider');
  if (provider) {
    const m = memberNamehash(provider, parent);
    if ('error' in m) return m;
    search.provider = m.hash;
  }
  const customer = params.get('customer');
  if (customer) {
    if (!isAddress(customer, { strict: false })) return { error: 'customer is an address.' };
    search.customer = customer.toLowerCase() as Hex;
  }
  const status = params.get('status');
  if (status) {
    for (const s of status.split(',').map((x) => x.trim()).filter(Boolean)) {
      const known = JOB_STATUSES.find((k) => k.toLowerCase() === s.toLowerCase());
      if (!known) return { error: `status is any of: ${JOB_STATUSES.join(', ')}.` };
      if (!search.statuses.includes(known)) search.statuses.push(known);
    }
  }
  const limit = intParam(params.get('limit'), 'limit', DEFAULT_JOB_LIMIT, 1, MAX_JOB_LIMIT);
  if (typeof limit === 'object') return limit;
  const offset = intParam(params.get('offset'), 'offset', 0, 0, 1_000_000);
  if (typeof offset === 'object') return offset;
  return { search: { ...search, limit, offset } };
}

export const reviewAuthor = (jobId: string | number | bigint) => `the Customer of Job #${jobId}`;

/** The Escrow's counters with the average score they give. */
export function reputationView(c: Omit<ReputationView, 'averageScore'>): ReputationView {
  return { ...c, averageScore: c.reviewCount ? Math.round((c.scoreSum / c.reviewCount) * 100) / 100 : null };
}
