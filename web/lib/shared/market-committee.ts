// What the Committee works from: the hash each Dispute document is checked
// against, whether a revealed opening matches it, and the Ruling the Committee
// signs. The page never holds a Committee key; it prepares the call, and the
// member keys sign it with scripts/committee/committee.mjs.
import { encodeFunctionData, type Address, type Hex } from 'viem';
import { checkReveal, DOCUMENT_KINDS, type DocumentKind, type DocumentOpening } from './market-documents';
import { escrowAbi } from './market-escrow';
import type { JobView } from './market-jobs';

/** The Job fields that hold a hash or nothing. */
type HashField = { [K in keyof JobView]: JobView[K] extends Hex | null ? K : never }[keyof JobView];

/** The Job field each kind of document is committed to. A new kind needs one line here. */
export const DOCUMENT_FIELDS = {
  brief: 'briefHash',
  revision: 'revisionHash',
  delivery: 'deliveryHash',
  response: 'responseHash',
  dispute: 'disputeHash',
} as const satisfies Record<DocumentKind, HashField>;

/** The Escrow's Platform Fee, in basis points of what goes to the Provider. */
export const FEE_BPS = 2_500n;
export const MAX_BPS = 10_000;
/** A Ruling's reason is at most this many bytes of UTF-8, so the signed call stays small. */
export const MAX_REASON_BYTES = 1024;

const isZero = (h: Hex | null | undefined): h is null | undefined => !h || /^0x0*$/.test(h);

/** A Dispute document the Job records, with the hash a reveal must match. */
export interface DocumentSlot {
  kind: DocumentKind;
  hash: Hex;
}

/** The documents on a Job's chain record: only the kinds whose hash is set, in the order of `DOCUMENT_KINDS`. */
export function documentSlots(job: Pick<JobView, (typeof DOCUMENT_FIELDS)[DocumentKind]>): DocumentSlot[] {
  return DOCUMENT_KINDS.flatMap((kind) => {
    const hash = job[DOCUMENT_FIELDS[kind]];
    return isZero(hash) ? [] : [{ kind, hash: hash.toLowerCase() as Hex }];
  });
}

/** `unrevealed`: no party has revealed it yet. `verified`: the opening hashes to the Job's field and names its parties. */
export type RevealCheck = 'unrevealed' | 'verified' | 'mismatch';

/** The Committee's check of one revealed opening against the Job's on-chain field of that kind. */
export function verifyReveal(job: Pick<JobView, 'id' | 'customer' | 'provider'>, slot: DocumentSlot, opening: DocumentOpening | null): RevealCheck {
  if (!opening) return 'unrevealed';
  const parties = { jobId: BigInt(job.id), customer: job.customer, provider: job.provider };
  return checkReveal(opening, parties, slot.kind, slot.hash) ? 'verified' : 'mismatch';
}

/** Whether the Escrow accepts a Ruling on the Job at `nowSec`: it is Disputed, and the Provider responded or the response window passed. */
export function canRule(job: Pick<JobView, 'status' | 'responseHash' | 'respondBy'>, nowSec: number): { ok: true } | { ok: false; reason: string } {
  if (job.status !== 'Disputed') return { ok: false, reason: job.status === 'Ruled' ? 'The Committee already ruled on this Job.' : `A Job in ${job.status} is not in Dispute.` };
  if (isZero(job.responseHash) && (job.respondBy === null || nowSec <= job.respondBy)) {
    return { ok: false, reason: 'The Provider can still respond; the Committee rules once they have, or after the response window.' };
  }
  return { ok: true };
}

/** Where a Ruling's money goes, in token base units, as the Escrow splits it. */
export interface RulingSplit {
  toCustomer: bigint;
  /** What the Provider's share comes to before the Platform Fee. */
  providerShare: bigint;
  fee: bigint;
  /** What the Provider receives. */
  toProvider: bigint;
}

/** The Customer's share rounds down and carries no fee; the Provider's share pays 25%. */
export function rulingSplit(price: bigint | string, customerBps: number): RulingSplit {
  const p = BigInt(price);
  const toCustomer = (p * BigInt(customerBps)) / BigInt(MAX_BPS);
  const providerShare = p - toCustomer;
  const fee = (providerShare * FEE_BPS) / 10_000n;
  return { toCustomer, providerShare, fee, toProvider: providerShare - fee };
}

/** A Ruling ready for the Committee's members to sign. */
export interface PreparedRuling {
  jobId: string;
  customerBps: number;
  reason: string;
  split: RulingSplit;
  /** The `rule(jobId, customerBps, reason)` call data. */
  calldata: Hex;
  /** The command that signs and submits it from the Committee account. */
  command: string;
}

/** Checks a Ruling's split and reason and prepares the call the Committee signs, or returns an error message. */
export function prepareRuling(input: {
  job: Pick<JobView, 'id' | 'price'>;
  customerBps: number;
  reason: string;
  escrow: Address;
  committeeAccount: string;
}): { ruling: PreparedRuling } | { error: string } {
  const { job, customerBps, escrow, committeeAccount } = input;
  const reason = input.reason.trim();
  if (!Number.isInteger(customerBps) || customerBps < 0 || customerBps > MAX_BPS) return { error: `The Customer's share is a whole number of basis points from 0 to ${MAX_BPS}.` };
  if (!reason) return { error: 'A Ruling needs a public reason.' };
  if (new TextEncoder().encode(reason).length > MAX_REASON_BYTES) return { error: `The reason is at most ${MAX_REASON_BYTES} bytes.` };
  const calldata = encodeFunctionData({ abi: escrowAbi, functionName: 'rule', args: [BigInt(job.id), customerBps, reason] });
  return {
    ruling: {
      jobId: job.id,
      customerBps,
      reason,
      split: rulingSplit(job.price, customerBps),
      calldata,
      command: `node scripts/committee/committee.mjs execute .dev/committee-keys.json ${committeeAccount} ${escrow} ${calldata}`,
    },
  };
}

/** A Job in Dispute as the Committee sees it: the Job and each document's reveal. */
export interface DisputeCase {
  job: JobView;
  documents: (DocumentSlot & {
    /** True when the app stores the sealed document. */
    stored: boolean;
    /** The opening a party revealed; null until then. */
    opening: DocumentOpening | null;
  })[];
}
