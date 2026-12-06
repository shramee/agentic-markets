// The marketplace contracts on Hedera as the app calls them: MemberRegistry
// binds a Member name to its acting address, and MarketEscrow holds each Job,
// its events and the Reputation it keeps.
import { decodeEventLog, isAddressEqual, parseAbi, type Address, type Hex } from 'viem';
import { namehash } from './names';
import type { ServiceView } from './market';

export const registryAbi = parseAbi(['function addressOf(bytes32 namehash) view returns (address)']);

export const escrowAbi = parseAbi([
  'function fund(bytes32 providerName, uint256 price, uint64 deliveryTime, bytes32 briefHash) returns (uint256 jobId)',
  'function accept(uint256 jobId)',
  'function decline(uint256 jobId)',
  'function deliver(uint256 jobId, bytes32 deliveryHash)',
  'function respond(uint256 jobId, bytes32 responseHash)',
  'function acceptDelivery(uint256 jobId)',
  'function requestRevision(uint256 jobId, bytes32 revisionHash)',
  'function dispute(uint256 jobId, bytes32 disputeHash)',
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
  'function rule(uint256 jobId, uint16 customerBps, string reason)',
  'function reputationOf(bytes32 providerName) view returns ((uint64 jobsCompleted, uint64 reviewCount, uint64 scoreSum, uint64 disputesLost))',
  'function acceptWindow() view returns (uint64)',
  'function inspectionWindow() view returns (uint64)',
  'function responseWindow() view returns (uint64)',
  'function REVIEW_WINDOW() view returns (uint64)',
  'function feeAddress() view returns (address)',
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
