import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type Hex } from 'viem';
import { namehash } from 'viem/ens';
import { escrowAbi, fundedJob, jobTerms } from './market-escrow';

const escrow: Hex = '0xe9F6140518Ea97C86f2Cc36c710A2e6abF946f81';
const provider: Hex = '0x945D639e2f7Ae1a5da8a9817E07f7C499095F061';
const customer: Hex = '0x1111111111111111111111111111111111111111';
const briefHash: Hex = `0x${'ab'.repeat(32)}`;

describe('jobTerms', () => {
  it("copies the Service's price and delivery time, keyed by the Provider's namehash", () => {
    expect(jobTerms({ provider: 'writer.agent.mistcash.eth', price: 2_500_000, deliveryHours: 48 })).toEqual({
      provider: 'writer.agent.mistcash.eth',
      providerName: namehash('writer.agent.mistcash.eth'),
      price: 2_500_000n,
      deliveryTime: 172_800n,
    });
  });
});

describe('fundedJob', () => {
  const providerName = namehash('writer.agent.mistcash.eth');
  const log = (address: Hex) => ({
    address,
    topics: encodeEventTopics({ abi: escrowAbi, eventName: 'JobFunded', args: { jobId: 9n, providerName, provider } }) as Hex[],
    data: encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }, { type: 'uint64' }, { type: 'bytes32' }], [customer, 2_500_000n, 172_800n, briefHash]),
  });

  it("reads the Job from the Escrow's JobFunded event", () => {
    const transfer = { address: '0x246543ec5a18C7A309BBb1a487257F8FDC14d5fB' as Hex, topics: [`0x${'dd'.repeat(32)}`] as Hex[], data: '0x' as Hex };
    expect(fundedJob(escrow, [transfer, log(escrow)])).toEqual({ jobId: 9n, providerName, provider, customer, price: 2_500_000n, deliveryTime: 172_800n, briefHash });
  });

  it("ignores another contract's event of the same shape", () => {
    expect(fundedJob(escrow, [log('0x2222222222222222222222222222222222222222')])).toBeNull();
  });
});
