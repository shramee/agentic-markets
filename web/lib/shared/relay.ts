import { erc20Abi, isAddressEqual, parseAbi, parseEventLogs, toFunctionSelector, type Hex } from 'viem';

/**
 * MIST spends carry their own authorization (a proof), so the relayer submits
 * them. A withdrawal goes through the RelayRouter, which pays the relayer out
 * of it (docs/relay-middleware.md).
 */
export const HANDLE_ZKP = toFunctionSelector('handleZkp(uint256[8],uint256[14],uint256[])');

export const isSpend = (data: Hex) => data.slice(0, 10).toLowerCase() === HANDLE_ZKP;

/** The terms a spend binds as `txPayload`. `relayerFee` counts in the EVM's native unit (tinybars on Hedera). */
export interface RelayTerms {
  swapToFeeAmount: bigint;
  relayerFee: bigint;
  finalRecipient: Hex;
}

/** What a relayed withdrawal costs, quoted before proving. Bigints travel as decimal strings. */
export interface RelayQuote {
  /** The spend withdraws `swapToFeeAmount` (plus any amount for the recipient) to this router. */
  router: Hex;
  terms: { swapToFeeAmount: string; relayerFee: string; finalRecipient: Hex };
  /** The `txPayload` the proof binds. */
  payload: string;
  /** Relayed transactions the fee pays for: 2 when it also covers a private send. */
  covers: number;
  /** The relayer's fee: `gasLimit` at `gasPrice` (wei), plus `cutBps`. */
  gasLimit: string;
  gasPrice: string;
  cutBps: number;
  /** Native amounts in display units: the relayer's fee and the gas bought for the recipient. */
  feeNative: string;
  gasNative: string;
  /** Token units the swap spends on each, at the quoted price. */
  feeIn: string;
  gasIn: string;
}

export function termsOf(q: RelayQuote): RelayTerms {
  const t = q.terms;
  return { swapToFeeAmount: BigInt(t.swapToFeeAmount), relayerFee: BigInt(t.relayerFee), finalRecipient: t.finalRecipient };
}

/** What the RelayRouter emits for each relayed withdrawal: `nativeOut` is what the pool bought, `relayerFee` the part that pays the relayer. */
const routerAbi = parseAbi(['event Relayed(address indexed finalRecipient, address indexed relayer, uint256 withdrawn, uint256 swapped, uint256 nativeOut, uint256 relayerFee)']);

/**
 * What a transaction paid `recipient`, read from its logs: the tokens it
 * transferred to it, and the native gas (the EVM's native unit) the router
 * bought for it, which is `nativeOut` less the relayer's fee.
 */
export function paidTo(logs: { address: Hex; topics: readonly (Hex | readonly Hex[] | null)[]; data: Hex }[], { token, router, recipient }: { token: Hex; router: Hex; recipient: Hex }) {
  const tokens = parseEventLogs({ abi: erc20Abi, logs: logs as never, eventName: 'Transfer' })
    .filter((l) => isAddressEqual(l.address, token) && isAddressEqual(l.args.to, recipient))
    .reduce((sum, l) => sum + l.args.value, 0n);
  const native = parseEventLogs({ abi: routerAbi, logs: logs as never, eventName: 'Relayed' })
    .filter((l) => isAddressEqual(l.address, router) && isAddressEqual(l.args.finalRecipient, recipient))
    .reduce((sum, l) => sum + l.args.nativeOut - l.args.relayerFee, 0n);
  return { token: tokens, native };
}
