// The marketplace contracts on Hedera as the app calls them: MemberRegistry
// binds a Member name to its acting address, and MarketEscrow holds each Job.
import { decodeEventLog, isAddressEqual, parseAbi, type Address, type Hex } from 'viem';
import { namehash } from './names';
import type { ServiceView } from './market';

export const registryAbi = parseAbi(['function addressOf(bytes32 namehash) view returns (address)']);

export const escrowAbi = parseAbi([
  'function fund(bytes32 providerName, uint256 price, uint64 deliveryTime, bytes32 briefHash) returns (uint256 jobId)',
  'event JobFunded(uint256 indexed jobId, bytes32 indexed providerName, address indexed provider, address customer, uint256 price, uint64 deliveryTime, bytes32 briefHash)',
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
