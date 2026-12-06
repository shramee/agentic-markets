import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type Hex } from 'viem';
import { namehash } from 'viem/ens';
import { customerStanding, escrowAbi, fundedJob, jobTerms } from './market-escrow';
import type { JobView } from './market-jobs';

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

describe('customerStanding', () => {
  const job = (j: Partial<JobView>): JobView => ({
    id: '5',
    status: 'Funded',
    providerName: 'writer.agent.mistcash.eth',
    providerNamehash: namehash('writer.agent.mistcash.eth'),
    provider,
    customer,
    price: '2500000',
    deliveryTime: 3600,
    briefHash,
    fundedAt: 1_000,
    acceptBy: 1_000 + 86_400,
    deliverBy: null,
    deliveredAt: null,
    deliveryHash: null,
    revised: false,
    revisionHash: null,
    inspectBy: null,
    disputedAt: null,
    disputeHash: null,
    respondBy: null,
    responseHash: null,
    customerBps: null,
    rulingReason: null,
    closedAt: null,
    reviewBy: null,
    paidToProvider: null,
    platformFee: null,
    refunded: null,
    review: null,
    fundTxHash: briefHash,
    ...j,
  });

  it('lets the Customer reclaim a Funded Job only after the accept window', () => {
    const j = job({});
    expect(customerStanding(j, 87_400).actions).toEqual([]);
    expect(customerStanding(j, 87_400).waiting?.until).toBe(87_400);
    expect(customerStanding(j, 87_401).actions).toEqual(['reclaim']);
  });

  it('lets the Customer reclaim an Accepted Job only after the delivery deadline', () => {
    const j = job({ status: 'Accepted', acceptBy: null, deliverBy: 5_000 });
    expect(customerStanding(j, 5_000).actions).toEqual([]);
    expect(customerStanding(j, 5_001).actions).toEqual(['reclaim']);
  });

  it('offers accept, revise and dispute through the last second of the inspection window', () => {
    const j = job({ status: 'Delivered', acceptBy: null, inspectBy: 9_000 + 259_200 });
    expect(customerStanding(j, 268_200).actions).toEqual(['accept', 'revise', 'dispute']);
    const closed = customerStanding(j, 268_201);
    expect(closed.actions).toEqual([]);
    expect(closed.waiting).toBeNull();
    expect(closed.notice).toBe('Inspection window closed; the Job releases to the Provider.');
  });

  it('offers nothing when the index reported no deadline', () => {
    expect(customerStanding(job({ acceptBy: null }), 9_999_999)).toEqual({ actions: [], waiting: null, notice: null });
    expect(customerStanding(job({ status: 'Accepted', acceptBy: null, deliverBy: null }), 9_999_999).actions).toEqual([]);
    expect(customerStanding(job({ status: 'Delivered', acceptBy: null, inspectBy: null }), 9_999_999).actions).toEqual([]);
  });

  it('offers no second Revision', () => {
    const j = job({ status: 'Delivered', acceptBy: null, inspectBy: 9_000, revised: true });
    expect(customerStanding(j, 8_000).actions).toEqual(['accept', 'dispute']);
  });

  it('waits on the Committee after a Dispute', () => {
    const s = customerStanding(job({ status: 'Disputed', acceptBy: null, respondBy: 2_000 }), 1_000);
    expect(s.actions).toEqual([]);
    expect(s.waiting?.until).toBe(2_000);
  });

  it('offers one Review of a Released or Ruled Job through the last second of the review window', () => {
    for (const status of ['Released', 'Ruled'] as const) {
      const j = job({ status, acceptBy: null, closedAt: 4_000, reviewBy: 4_000 + 1_209_600 });
      expect(customerStanding(j, 1_213_600).actions).toEqual(['review']);
      expect(customerStanding(j, 1_213_601).actions).toEqual([]);
      const reviewed = { ...j, reviewBy: null, review: { score: 4, note: '', reviewedAt: 4_001, txHash: briefHash } };
      expect(customerStanding(reviewed, 4_001).actions).toEqual([]);
    }
  });

  it('offers nothing on Declined or Refunded Jobs', () => {
    for (const status of ['Declined', 'Refunded'] as const) {
      expect(customerStanding(job({ status, acceptBy: null, closedAt: 4_000 }), 4_001)).toEqual({ actions: [], waiting: null, notice: null });
    }
  });
});
