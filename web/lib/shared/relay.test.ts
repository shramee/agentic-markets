import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, erc20Abi, parseAbi, type Hex } from 'viem';
import { paidTo } from './relay';

const token: Hex = '0x246543ec5a18C7A309BBb1a487257F8FDC14d5fB';
const router: Hex = '0xC25B5Dbb777d7aA7dAaC18E2CA257556Defb1D12';
const relayer: Hex = '0x83f188a7ab0bf25c7e8d688fb70cc273d4dd01b6';
const agent: Hex = '0x1a96000000000000000000000000000000001f2b';
const other: Hex = '0x2222222222222222222222222222222222222222';

const relayedAbi = parseAbi(['event Relayed(address indexed finalRecipient, address indexed relayer, uint256 withdrawn, uint256 swapped, uint256 nativeOut, uint256 relayerFee)']);

const relayed = (finalRecipient: Hex, nativeOut: bigint, relayerFee: bigint, at: Hex = router) => ({
  address: at,
  topics: encodeEventTopics({ abi: relayedAbi, eventName: 'Relayed', args: { finalRecipient, relayer } }),
  data: encodeAbiParameters(
    [{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }],
    [5_000_000n, 4_000_000n, nativeOut, relayerFee],
  ),
});
const transfer = (to: Hex, value: bigint, at: Hex = token) => ({
  address: at,
  topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from: router, to } }),
  data: encodeAbiParameters([{ type: 'uint256' }], [value]),
});

const terms = { token, router, recipient: agent };

describe('paidTo', () => {
  it('counts the gas the router bought for the recipient: what the pool paid less the relayer fee', () => {
    expect(paidTo([relayed(agent, 5_000_000_000_000_000_000n, 4_000_000_000_000_000_000n)], terms)).toEqual({ token: 0n, native: 1_000_000_000_000_000_000n });
  });

  it('counts the tokens sent to the recipient and the gas together', () => {
    expect(paidTo([transfer(agent, 10_000_000n), relayed(agent, 5n, 1n)], terms)).toEqual({ token: 10_000_000n, native: 4n });
  });

  it('counts nothing paid to someone else, or emitted by another contract', () => {
    const logs = [transfer(other, 7n), relayed(other, 9n, 1n), transfer(agent, 3n, other), relayed(agent, 9n, 1n, other)];
    expect(paidTo(logs, terms)).toEqual({ token: 0n, native: 0n });
  });
});
