import { toFunctionSelector, type Hex } from 'viem';

/**
 * MIST spends carry their own authorization (a proof), so the relayer submits
 * them. Each goes through the RelayRouter, which pays the relayer out of the
 * spend's withdrawal.
 */
export const HANDLE_ZKP = toFunctionSelector('handleZkp(uint256[8],uint256[14],uint256[])');

export const isSpend = (data: Hex) => data.slice(0, 10).toLowerCase() === HANDLE_ZKP;

/** RelayRouter.Order. Native amounts count in the EVM's unit (tinybars on Hedera). */
export interface RelayOrder {
  recipient: Hex;
  relayer: Hex;
  fee: bigint;
  gas: bigint;
  maxIn: bigint;
  deadline: bigint;
}

/** What a relayed spend costs, quoted before proving. Bigints travel as decimal strings. */
export interface RelayQuote {
  /** The spend withdraws `maxIn` (plus any amount for the recipient) to this router. */
  router: Hex;
  order: { recipient: Hex; relayer: Hex; fee: string; gas: string; maxIn: string; deadline: string };
  /** The `txPayload` the proof binds. */
  payload: string;
  /** The relayer's gas: `gasLimit` at `gasPrice` (wei), plus `cutBps`. */
  gasLimit: string;
  gasPrice: string;
  cutBps: number;
  /** Native amounts in display units: the relayer's fee and the recipient's gas. */
  feeNative: string;
  gasNative: string;
  /** Token units the swap costs at the quoted price, split by what it buys. */
  feeIn: string;
  gasIn: string;
}

export function orderOf(q: RelayQuote): RelayOrder {
  const o = q.order;
  return { ...o, fee: BigInt(o.fee), gas: BigInt(o.gas), maxIn: BigInt(o.maxIn), deadline: BigInt(o.deadline) };
}
