// The marketplace contracts on Hedera as the app calls them: MemberRegistry
// binds a Member name to its acting address, and MarketEscrow holds each Job,
// its events and the Reputation it keeps.
import { decodeEventLog, isAddressEqual, parseAbi, type Address, type Hex } from 'viem';
import { namehash } from './names';
import type { ServiceView } from './market';

export const registryAbi = parseAbi(['function addressOf(bytes32 namehash) view returns (address)']);

export const escrowAbi = parseAbi([
  'struct Job { address customer; uint64 fundedAt; uint8 status; address provider; uint64 deliverBy; uint64 deliveryTime; uint256 price; bytes32 providerName; bytes32 briefHash; uint64 deliveredAt; bool revised; bytes32 deliveryHash; bytes32 revisionHash; uint64 disputedAt; uint16 customerBps; bytes32 disputeHash; bytes32 responseHash; uint64 closedAt; uint8 score; }',
  'function fund(bytes32 providerName, uint256 price, uint64 deliveryTime, bytes32 briefHash) returns (uint256 jobId)',
  'function getJob(uint256 jobId) view returns (Job)',
  'function jobCount() view returns (uint256)',
  'function acceptWindow() view returns (uint64)',
  'function inspectionWindow() view returns (uint64)',
  'function responseWindow() view returns (uint64)',
  'function REVIEW_WINDOW() view returns (uint64)',
  'function acceptDelivery(uint256 jobId)',
  'function requestRevision(uint256 jobId, bytes32 revisionHash)',
  'function dispute(uint256 jobId, bytes32 disputeHash)',
  'function reclaim(uint256 jobId)',
  'function review(uint256 jobId, uint8 score, string note)',
  'event JobFunded(uint256 indexed jobId, bytes32 indexed providerName, address indexed provider, address customer, uint256 price, uint64 deliveryTime, bytes32 briefHash)',
  'event JobAccepted(uint256 indexed jobId, uint64 deliverBy)',
  'event JobDeclined(uint256 indexed jobId)',
  'event JobRefunded(uint256 indexed jobId, address indexed customer, uint256 amount)',
  'event JobDelivered(uint256 indexed jobId, bytes32 deliveryHash)',
  'event DeliveryAccepted(uint256 indexed jobId)',
  'event RevisionRequested(uint256 indexed jobId, bytes32 revisionHash, uint64 deliverBy)',
  'event JobReleased(uint256 indexed jobId, address indexed provider, uint256 amount, uint256 fee)',
  'event JobDisputed(uint256 indexed jobId, bytes32 disputeHash, uint64 respondBy)',
  'event DisputeResponded(uint256 indexed jobId, bytes32 responseHash)',
  'event JobRuled(uint256 indexed jobId, uint16 customerBps, string reason)',
  'event JobReviewed(uint256 indexed jobId, bytes32 indexed providerName, uint8 score, string note)',
  'function reputationOf(bytes32 providerName) view returns ((uint64 jobsCompleted, uint64 reviewCount, uint64 scoreSum, uint64 disputesLost))',
  'function acceptWindow() view returns (uint64)',
  'function inspectionWindow() view returns (uint64)',
  'function responseWindow() view returns (uint64)',
  'function REVIEW_WINDOW() view returns (uint64)',
]);

/** What a Job copies from its Service when funded. */
export interface JobTerms {
  /** The Provider's Member name and its namehash, which the Escrow keys the Job by. */
  provider: string;
  providerName: Hex;
  /** Token base units. */
  price: bigint;
  /** Seconds the Provider has to deliver once they accept. */
  deliveryTime: bigint;
}

export function jobTerms(service: Pick<ServiceView, 'provider' | 'price' | 'deliveryHours'>): JobTerms {
  return {
    provider: service.provider,
    providerName: namehash(service.provider),
    price: BigInt(service.price),
    deliveryTime: BigInt(service.deliveryHours) * 3600n,
  };
}

/** A JobFunded event as the Escrow emits it. */
export interface FundedJob {
  jobId: bigint;
  providerName: Hex;
  provider: Address;
  customer: Address;
  price: bigint;
  deliveryTime: bigint;
  briefHash: Hex;
}

/** The Job a `fund` receipt opened, read from its JobFunded event. */
export function fundedJob(escrow: Address, logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[]): FundedJob | null {
  for (const log of logs) {
    if (!isAddressEqual(log.address, escrow)) continue;
    try {
      const e = decodeEventLog({ abi: escrowAbi, eventName: 'JobFunded', data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      return e.args;
    } catch {
      // Another event of the Escrow's.
    }
  }
  return null;
}

/** `MarketEscrow.Status`, in enum order. */
export const JOB_STATUS = ['None', 'Funded', 'Accepted', 'Declined', 'Refunded', 'Delivered', 'Released', 'Disputed', 'Ruled'] as const;
export type JobStatus = (typeof JOB_STATUS)[number];

/** A Job as `getJob` returns it. */
export interface EscrowJob {
  customer: Address;
  fundedAt: bigint;
  status: JobStatus;
  provider: Address;
  deliverBy: bigint;
  deliveryTime: bigint;
  price: bigint;
  providerName: Hex;
  briefHash: Hex;
  deliveredAt: bigint;
  revised: boolean;
  deliveryHash: Hex;
  revisionHash: Hex;
  disputedAt: bigint;
  customerBps: number;
  disputeHash: Hex;
  responseHash: Hex;
  closedAt: bigint;
  score: number;
}

/** The raw `getJob` result with its status named. */
export function escrowJob(raw: Omit<EscrowJob, 'status'> & { status: number }): EscrowJob {
  return { ...raw, status: JOB_STATUS[raw.status] ?? 'None' };
}

/** The Escrow's windows, in seconds. */
export interface EscrowWindows {
  accept: bigint;
  inspection: bigint;
  response: bigint;
  review: bigint;
}

/** What a Customer key can do on a Job. */
export type CustomerAction = 'reclaim' | 'accept' | 'revise' | 'dispute' | 'review';

/** Where a Job stands for its Customer: what they can do now and what they wait for. */
export interface CustomerStanding {
  actions: CustomerAction[];
  /** What happens next and the last second it can, for display. */
  waiting: { what: string; until: bigint } | null;
}

/**
 * Applies the Escrow's windows (all inclusive of their last second) to a Job at
 * chain time `now`, the way `MarketEscrow` checks them.
 */
export function customerStanding(job: EscrowJob, w: EscrowWindows, now: bigint): CustomerStanding {
  switch (job.status) {
    case 'Funded': {
      const until = job.fundedAt + w.accept;
      return now > until ? { actions: ['reclaim'], waiting: null } : { actions: [], waiting: { what: 'The Provider accepts or declines', until } };
    }
    case 'Accepted':
      return now > job.deliverBy
        ? { actions: ['reclaim'], waiting: null }
        : { actions: [], waiting: { what: job.revised ? 'The Provider redelivers' : 'The Provider delivers', until: job.deliverBy } };
    case 'Delivered': {
      const until = job.deliveredAt + w.inspection;
      if (now > until) return { actions: [], waiting: null };
      return { actions: job.revised ? ['accept', 'dispute'] : ['accept', 'revise', 'dispute'], waiting: { what: 'Inspection window', until } };
    }
    case 'Disputed':
      return { actions: [], waiting: { what: 'The Provider responds, then the Committee rules', until: job.disputedAt + w.response } };
    case 'Released':
    case 'Ruled': {
      const until = job.closedAt + w.review;
      return job.score === 0 && now <= until ? { actions: ['review'], waiting: { what: 'Review window', until } } : { actions: [], waiting: null };
    }
    default:
      return { actions: [], waiting: null };
  }
}

/** A Review note is at most this many bytes of UTF-8. */
export const MAX_NOTE_BYTES = 280;
