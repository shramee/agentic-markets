import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type Hex } from 'viem';
import { namehash } from 'viem/ens';
import { customerStanding, escrowAbi, escrowJob, fundedJob, jobTerms, type EscrowJob, type EscrowWindows } from './market-escrow';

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
  const w: EscrowWindows = { accept: 24n * 3600n, inspection: 72n * 3600n, response: 72n * 3600n, review: 14n * 86_400n };
  const job = (j: Partial<EscrowJob>): EscrowJob => ({
    customer,
    fundedAt: 1_000n,
    status: 'Funded',
    provider,
    deliverBy: 0n,
    deliveryTime: 3600n,
    price: 2_500_000n,
    providerName: namehash('writer.agent.mistcash.eth'),
    briefHash,
    deliveredAt: 0n,
    revised: false,
    deliveryHash: `0x${'00'.repeat(32)}`,
    revisionHash: `0x${'00'.repeat(32)}`,
    disputedAt: 0n,
    customerBps: 0,
    disputeHash: `0x${'00'.repeat(32)}`,
    responseHash: `0x${'00'.repeat(32)}`,
    closedAt: 0n,
    score: 0,
    ...j,
  });

  it('names the status from the enum order', () => {
    expect(escrowJob({ ...job({}), status: 5 }).status).toBe('Delivered');
    expect(escrowJob({ ...job({}), status: 8 }).status).toBe('Ruled');
  });

  it('lets the Customer reclaim a Funded Job only after the accept window', () => {
    expect(customerStanding(job({}), w, 1_000n + w.accept).actions).toEqual([]);
    expect(customerStanding(job({}), w, 1_000n + w.accept + 1n).actions).toEqual(['reclaim']);
    expect(customerStanding(job({}), w, 1_000n).waiting?.until).toBe(1_000n + w.accept);
  });

  it('lets the Customer reclaim an Accepted Job only after the delivery deadline', () => {
    const j = job({ status: 'Accepted', deliverBy: 5_000n });
    expect(customerStanding(j, w, 5_000n).actions).toEqual([]);
    expect(customerStanding(j, w, 5_001n).actions).toEqual(['reclaim']);
  });

  it('offers accept, revise and dispute through the last second of the inspection window', () => {
    const j = job({ status: 'Delivered', deliveredAt: 9_000n });
    const last = 9_000n + w.inspection;
    expect(customerStanding(j, w, last).actions).toEqual(['accept', 'revise', 'dispute']);
    expect(customerStanding(j, w, last + 1n)).toEqual({ actions: [], waiting: null });
  });

  it('offers no second Revision', () => {
    const j = job({ status: 'Delivered', deliveredAt: 9_000n, revised: true });
    expect(customerStanding(j, w, 9_001n).actions).toEqual(['accept', 'dispute']);
  });

  it('waits on the Committee after a Dispute', () => {
    const s = customerStanding(job({ status: 'Disputed', disputedAt: 2_000n }), w, 3_000n);
    expect(s.actions).toEqual([]);
    expect(s.waiting?.until).toBe(2_000n + w.response);
  });

  it('offers one Review of a Released or Ruled Job through the last second of the review window', () => {
    for (const status of ['Released', 'Ruled'] as const) {
      const j = job({ status, closedAt: 4_000n });
      expect(customerStanding(j, w, 4_000n + w.review).actions).toEqual(['review']);
      expect(customerStanding(j, w, 4_000n + w.review + 1n).actions).toEqual([]);
      expect(customerStanding({ ...j, score: 4 }, w, 4_001n).actions).toEqual([]);
    }
  });

  it('offers nothing on Declined, Refunded or unknown Jobs', () => {
    for (const status of ['None', 'Declined', 'Refunded'] as const) {
      expect(customerStanding(job({ status, closedAt: 4_000n }), w, 4_001n)).toEqual({ actions: [], waiting: null });
    }
  });
});
