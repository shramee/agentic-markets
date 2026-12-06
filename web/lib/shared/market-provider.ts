// What a Provider's Agent needs of the MarketEscrow to work a Job: the calls
// it signs, the Job as the Escrow stores it, and the check of a Job's terms
// against the Agent's own Services.
import { parseAbi, type Address, type Hex } from 'viem';
import { JOB_STATUSES, type JobStatus } from './market-jobs';

export const providerEscrowAbi = parseAbi([
  'function accept(uint256 jobId)',
  'function decline(uint256 jobId)',
  'function deliver(uint256 jobId, bytes32 deliveryHash)',
  'function acceptBy(uint256 jobId) view returns (uint256)',
  'function getJob(uint256 jobId) view returns ((address customer, uint64 fundedAt, uint8 status, address provider, uint64 deliverBy, uint64 deliveryTime, uint256 price, bytes32 providerName, bytes32 briefHash, uint64 deliveredAt, bool revised, bytes32 deliveryHash, bytes32 revisionHash, uint64 disputedAt, uint16 customerBps, bytes32 disputeHash, bytes32 responseHash, uint64 closedAt, uint8 score))',
]);

/** The Escrow's `Status` enum: 0 is None, then the Job statuses in order. */
export const jobStatusName = (status: number): JobStatus | 'None' => (status === 0 ? 'None' : (JOB_STATUSES[status - 1] ?? 'None'));

/** The fields of an Escrow Job that the Provider's actions check. */
export interface OnChainJob {
  customer: Address;
  status: number;
  provider: Address;
  deliverBy: bigint;
  deliveryTime: bigint;
  price: bigint;
  briefHash: Hex;
}

/** The terms of a Service a Job is compared with. */
export interface ServiceTermsView {
  title: string;
  /** Token base units. */
  price: number | string;
  deliveryHours: number;
}

type Terms = Pick<OnChainJob, 'price' | 'deliveryTime'>;

const matches = (job: Terms, s: ServiceTermsView) => job.price === BigInt(s.price) && job.deliveryTime === BigInt(s.deliveryHours) * 3600n;

/** Whether a Job carries the price and delivery time of one of the Provider's own Services. */
export const termsMatch = (job: Terms, services: readonly ServiceTermsView[]) => services.some((s) => matches(job, s));

/**
 * The Escrow copies a Job's price and delivery time from whatever the Customer
 * sends, so a Provider checks them against their own Services before
 * accepting. Returns null on a match, else a message naming the Job's terms and
 * the Services' (`show` formats a price).
 */
export function termsMismatch(job: Terms, services: readonly ServiceTermsView[], show: (price: bigint) => string): string | null {
  if (termsMatch(job, services)) return null;
  const offered = services.length ? services.map((s) => `"${s.title}" at ${show(BigInt(s.price))} in ${s.deliveryHours}h`).join('; ') : 'none';
  return `The Job's terms (${show(job.price)}, ${Number(job.deliveryTime) / 3600}h to deliver) match none of your Services (${offered}). Decline it, or edit a Service to match.`;
}
