import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bytesToHex, decodeFunctionData, encodeAbiParameters, encodeEventTopics, erc20Abi, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

// The real database, key encryption, policy check and document sealing run;
// the chain, the index, the ENS read and the sends are stubbed, so the tests
// assert what the agent's key signs and in what order.
vi.mock('server-only', () => ({}));
const ESCROW = '0xe9F6140518Ea97C86f2Cc36c710A2e6abF946f81';
const TOKEN = '0x246543ec5a18C7A309BBb1a487257F8FDC14d5fB';
vi.mock('../env', () => ({
  env: () => ({
    databasePath: ':memory:',
    keySecret: 'test-secret-test-secret-test-secret',
    chainId: 296,
    book: { reserve: '0x50B5C5B67B53DE0A0F756E7a63dB75a02d88DdbB', token: TOKEN },
    ens: { parent: 'agent.mistcash.eth' },
    nativeSymbol: 'HBAR',
  }),
  marketEnv: () => ({ escrow: ESCROW, registry: '0x90B422447770672b32A48A294ED892B8371102A6' }),
}));
const chain = vi.hoisted(() => ({
  sendFrom: vi.fn(),
  balances: vi.fn(),
  readContract: vi.fn(),
}));
vi.mock('../chain', () => ({
  sendFrom: chain.sendFrom,
  balances: chain.balances,
  mistChain: () => ({ publicClient: { readContract: chain.readContract } }),
  tokenInfo: async () => ({ decimals: 6, symbol: 'TestUSDC' }),
  parseToken: async (a: string | number) => BigInt(Math.round(Number(a) * 1e6)),
  formatToken: async (u: bigint | number) => String(Number(u) / 1e6),
}));
vi.mock('../relay', () => ({ quoteRelay: vi.fn() }));
vi.mock('../mist', async () => {
  const { decrypt } = await import('../secrets');
  return { ME: 'me', agentClient: vi.fn(), agentKey: (a: { encrypted_private_key: string }) => decrypt(a.encrypted_private_key), agentReceive: vi.fn() };
});
vi.mock('./ens', () => ({ EnsService: { resolve: vi.fn() } }));
const party = vi.hoisted(() => ({ providerParty: vi.fn() }));
vi.mock('@/lib/client/hire', () => ({ providerParty: party.providerParty }));
const index = vi.hoisted(() => ({ fresh: vi.fn(), job: vi.fn() }));
vi.mock('./market-indexer', () => ({ MarketIndexer: index }));

import { escrowAbi } from '../../shared/market-escrow';
import { inboxKeys } from '../../shared/receive';
import type { JobView } from '../../shared/market-jobs';
import { db, type AgentRow } from '../db';
import { encrypt } from '../secrets';
import { PolicyError } from './payments';
import { MarketError } from './market';
import { MarketCustomer, inspectable, reviewable } from './market-customer';

const agentPk = generatePrivateKey();
const provider = privateKeyToAccount(generatePrivateKey());
const providerInbox = bytesToHex(inboxKeys(generatePrivateKey()).publicKey);
const PROVIDER_NAME = 'alice.agent.mistcash.eth';

const service = (over: Record<string, unknown> = {}) => {
  const id = crypto.randomUUID();
  db()
    .prepare(
      `INSERT INTO services (id, provider, title, description, price, delivery_hours, brief_instructions, tags, paused, created_at, updated_at)
       VALUES (?, ?, 'Summarize a paper', 'Reads and summarizes.', ?, 24, 'Send the URL.', '[]', ?, 'now', 'now')`,
    )
    .run(id, PROVIDER_NAME, (over.price as number) ?? 2_000_000, over.paused ? 1 : 0);
  return id;
};

const agentRow = (over: Partial<AgentRow> = {}): AgentRow => {
  const row = {
    id: crypto.randomUUID(),
    owner_hash: 'owner',
    name: `buyer-${crypto.randomUUID().slice(0, 8)}`,
    ens_subname: `${crypto.randomUUID()}.agent.mistcash.eth`,
    device: crypto.randomUUID(),
    path: 'p',
    address: privateKeyToAccount(agentPk).address,
    encrypted_private_key: encrypt(agentPk),
    max_per_tx: 3_000_000,
    daily_limit: 5_000_000,
    spent_today: 0,
    last_reset_at: new Date().toISOString(),
    created_at: 'now',
    mist_wallet: null,
    ...over,
  } as AgentRow;
  db()
    .prepare(
      `INSERT INTO agents (id, owner_hash, name, ens_subname, device, path, address, encrypted_private_key, max_per_tx, daily_limit, spent_today, last_reset_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(row.id, row.owner_hash, row.name, row.ens_subname, row.device, row.path, row.address, row.encrypted_private_key, row.max_per_tx, row.daily_limit, row.spent_today, row.last_reset_at, row.created_at);
  return row;
};

const job = (over: Partial<JobView> = {}, customer = privateKeyToAccount(agentPk).address): JobView =>
  ({
    id: '9',
    status: 'Delivered',
    providerName: PROVIDER_NAME,
    provider: provider.address,
    customer,
    revised: false,
    inspectBy: Math.floor(Date.now() / 1000) + 3600,
    review: null,
    reviewBy: null,
    ...over,
  }) as JobView;

const fundedLog = (jobId: bigint) => ({
  address: ESCROW,
  topics: encodeEventTopics({ abi: escrowAbi, eventName: 'JobFunded', args: { jobId, providerName: `0x${'11'.repeat(32)}`, provider: provider.address } }),
  data: encodeAbiParameters(
    [{ type: 'address' }, { type: 'uint256' }, { type: 'uint64' }, { type: 'bytes32' }],
    [privateKeyToAccount(agentPk).address, 2_000_000n, 86_400n, `0x${'22'.repeat(32)}`],
  ),
});

const sent: { to: string; data: Hex }[] = [];
const docs = () => db().prepare('SELECT kind, job_id, customer, hash FROM job_documents ORDER BY rowid').all() as { kind: string; job_id: string; customer: string; hash: string }[];

async function fails<E extends Error>(p: Promise<unknown>, type: new (...a: never[]) => E) {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(type);
    return e as E;
  }
  throw new Error('Expected a refusal');
}

beforeEach(() => {
  db().exec('DELETE FROM tx_logs; DELETE FROM services; DELETE FROM agents; DELETE FROM job_documents');
  sent.length = 0;
  chain.sendFrom.mockReset().mockImplementation(async (_account, tx: { to: string; data: Hex }) => {
    sent.push(tx);
    const fund = tx.to === ESCROW && decodeFunctionData({ abi: escrowAbi, data: tx.data }).functionName === 'fund';
    return { hash: '0xaa', receipt: { transactionHash: `0x${String(sent.length).padStart(64, '0')}`, logs: fund ? [fundedLog(9n)] : [] } };
  });
  chain.balances.mockReset().mockResolvedValue({ usdc: 10_000_000n, native: 5n * 10n ** 18n });
  chain.readContract.mockReset().mockResolvedValue(0n);
  party.providerParty.mockReset().mockResolvedValue({ address: provider.address, inbox: providerInbox });
  index.fresh.mockReset().mockResolvedValue(undefined);
  index.job.mockReset().mockReturnValue(job());
});

describe('hire', () => {
  it('refuses a price above max_per_tx before anything is sealed or signed', async () => {
    const agent = agentRow({ max_per_tx: 1_000_000 });
    const e = await fails(MarketCustomer.hire(agent, { serviceId: service(), brief: 'Summarize it.' }), PolicyError);
    expect(e.message).toMatch(/per-transaction cap of 1 TestUSDC/);
    expect(sent).toEqual([]);
    expect(docs()).toEqual([]);
  });

  it('refuses a price above what is left of the daily limit', async () => {
    const agent = agentRow({ max_per_tx: 3_000_000, daily_limit: 3_000_000, spent_today: 2_000_000 });
    const e = await fails(MarketCustomer.hire(agent, { serviceId: service(), brief: 'Summarize it.' }), PolicyError);
    expect(e.message).toMatch(/daily limit: 1 TestUSDC left today/);
    expect(sent).toEqual([]);
  });

  it('refuses a paused or unknown Service and an empty brief', async () => {
    const agent = agentRow();
    expect((await fails(MarketCustomer.hire(agent, { serviceId: service({ paused: true }), brief: 'x' }), MarketError)).status).toBe(409);
    expect((await fails(MarketCustomer.hire(agent, { serviceId: 'nope', brief: 'x' }), MarketError)).status).toBe(404);
    expect((await fails(MarketCustomer.hire(agent, { serviceId: service(), brief: '  ' }), MarketError)).status).toBe(400);
    expect(sent).toEqual([]);
  });

  it('refuses when the wallet cannot cover the price or gas', async () => {
    const agent = agentRow();
    chain.balances.mockResolvedValue({ usdc: 1_000_000n, native: 10n ** 18n });
    expect((await fails(MarketCustomer.hire(agent, { serviceId: service(), brief: 'x' }), MarketError)).status).toBe(402);
    chain.balances.mockResolvedValue({ usdc: 5_000_000n, native: 0n });
    expect((await fails(MarketCustomer.hire(agent, { serviceId: service(), brief: 'x' }), MarketError)).message).toMatch(/gas/);
    expect(sent).toEqual([]);
  });

  it('stores the sealed brief, then approves and funds from the agent wallet, and counts the price as spent', async () => {
    const agent = agentRow();
    const r = await MarketCustomer.hire(agent, { serviceId: service(), brief: 'Summarize it.' });

    expect(r).toMatchObject({ jobId: '9', provider: PROVIDER_NAME, price: '2' });
    expect(docs()).toEqual([{ kind: 'brief', job_id: '0', customer: agent.address, hash: r.briefHash }]);
    expect(sent.map((t) => t.to)).toEqual([TOKEN, ESCROW]);
    const approve = decodeFunctionData({ abi: erc20Abi, data: sent[0].data });
    expect(approve).toMatchObject({ functionName: 'approve', args: [ESCROW, 2_000_000n] });
    const fund = decodeFunctionData({ abi: escrowAbi, data: sent[1].data });
    expect(fund.functionName).toBe('fund');
    expect(fund.args?.[1]).toBe(2_000_000n);
    expect(fund.args?.[2]).toBe(86_400n);
    expect(fund.args?.[3]).toBe(r.briefHash);

    const after = db().prepare('SELECT spent_today FROM agents WHERE id = ?').get(agent.id) as { spent_today: number };
    expect(after.spent_today).toBe(2_000_000);
    const log = db().prepare('SELECT type, amount FROM tx_logs WHERE agent_id = ?').get(agent.id);
    expect(log).toMatchObject({ type: 'hire', amount: 2_000_000 });
  });

  it('skips the approval when the Escrow already holds an allowance for the price', async () => {
    chain.readContract.mockResolvedValue(2_000_000n);
    await MarketCustomer.hire(agentRow(), { serviceId: service(), brief: 'x' });
    expect(sent.map((t) => t.to)).toEqual([ESCROW]);
  });
});

describe('actions on a Job', () => {
  const write = (i: number) => decodeFunctionData({ abi: escrowAbi, data: sent[i].data });

  it('accepts a Delivery from the agent that funded the Job', async () => {
    const r = await MarketCustomer.acceptDelivery(agentRow(), '9');
    expect(r.jobId).toBe('9');
    expect(write(0)).toMatchObject({ functionName: 'acceptDelivery', args: [9n] });
    expect(sent[0].to).toBe(ESCROW);
  });

  it('refuses another Customer\'s Job, an unknown Job and a bad id', async () => {
    index.job.mockReturnValue(job({}, privateKeyToAccount(generatePrivateKey()).address));
    expect((await fails(MarketCustomer.acceptDelivery(agentRow(), '9'), MarketError)).status).toBe(403);
    index.job.mockReturnValue(undefined);
    expect((await fails(MarketCustomer.acceptDelivery(agentRow(), '9'), MarketError)).status).toBe(404);
    expect((await fails(MarketCustomer.acceptDelivery(agentRow(), 'x'), MarketError)).status).toBe(400);
    expect(sent).toEqual([]);
  });

  it('seals a Revision note, stores it, then requests the Revision with its hash', async () => {
    const agent = agentRow();
    const r = await MarketCustomer.requestRevision(agent, '9', 'Add the limitations section.');
    expect(docs()).toEqual([{ kind: 'revision', job_id: '9', customer: agent.address, hash: r.revisionHash }]);
    expect(write(0)).toMatchObject({ functionName: 'requestRevision', args: [9n, r.revisionHash] });
  });

  it('refuses a second Revision', async () => {
    index.job.mockReturnValue(job({ revised: true }));
    expect((await fails(MarketCustomer.requestRevision(agentRow(), '9', 'again'), MarketError)).message).toMatch(/one Revision/);
    expect(sent).toEqual([]);
    expect(docs()).toEqual([]);
  });

  it('seals a Dispute statement, stores it, then disputes with its hash', async () => {
    const agent = agentRow();
    const r = await MarketCustomer.dispute(agent, '9', 'The summary omits section 3.');
    expect(docs()).toEqual([{ kind: 'dispute', job_id: '9', customer: agent.address, hash: r.disputeHash }]);
    expect(write(0)).toMatchObject({ functionName: 'dispute', args: [9n, r.disputeHash] });
  });

  it('seals only to the Provider the Job recorded', async () => {
    party.providerParty.mockResolvedValue({ address: privateKeyToAccount(generatePrivateKey()).address, inbox: providerInbox });
    expect((await fails(MarketCustomer.dispute(agentRow(), '9', 'x'), MarketError)).message).toMatch(/bound to another address/);
    expect(sent).toEqual([]);
  });

  it('refuses to accept, revise or dispute a Job that is not Delivered or whose window closed', async () => {
    for (const status of ['Funded', 'Accepted', 'Released', 'Disputed'] as const) {
      index.job.mockReturnValue(job({ status }));
      expect((await fails(MarketCustomer.acceptDelivery(agentRow(), '9'), MarketError)).status).toBe(409);
      expect((await fails(MarketCustomer.dispute(agentRow(), '9', 'x'), MarketError)).status).toBe(409);
    }
    index.job.mockReturnValue(job({ inspectBy: Math.floor(Date.now() / 1000) - 1 }));
    expect((await fails(MarketCustomer.acceptDelivery(agentRow(), '9'), MarketError)).message).toMatch(/inspection window has closed/);
    expect(sent).toEqual([]);
  });

  it('reviews a Released Job once', async () => {
    index.job.mockReturnValue(job({ status: 'Released', reviewBy: Math.floor(Date.now() / 1000) + 100 }));
    const r = await MarketCustomer.review(agentRow(), '9', 5, 'Clear and fast.');
    expect(r).toMatchObject({ jobId: '9', score: 5, note: 'Clear and fast.' });
    expect(write(0)).toMatchObject({ functionName: 'review', args: [9n, 5, 'Clear and fast.'] });
  });
});

describe('inspectable', () => {
  it('holds at the last second and fails one second past it', () => {
    const j = job({ inspectBy: 1000 });
    expect(() => inspectable(j, 1000)).not.toThrow();
    expect(() => inspectable(j, 1001)).toThrow(/closed/);
  });
});

describe('reviewable', () => {
  const closed = (over: Partial<JobView> = {}) => job({ status: 'Released', reviewBy: 1000, ...over });

  it('takes Released and Ruled Jobs only', () => {
    expect(reviewable(closed(), 4, 'ok', 10)).toEqual({ score: 4, note: 'ok' });
    expect(reviewable(closed({ status: 'Ruled' }), 1, undefined, 10)).toEqual({ score: 1, note: '' });
    for (const status of ['Funded', 'Accepted', 'Declined', 'Refunded', 'Delivered', 'Disputed'] as const) {
      expect(() => reviewable(closed({ status, reviewBy: null }), 4, '', 10)).toThrow(/only Released or Ruled/);
    }
  });

  it('takes scores 1 to 5 only', () => {
    for (const bad of [0, 6, -1, 2.5, '5', null, undefined, NaN]) expect(() => reviewable(closed(), bad, '', 10)).toThrow(/score is a whole number from 1 to 5/);
    for (const good of [1, 2, 3, 4, 5]) expect(reviewable(closed(), good, '', 10).score).toBe(good);
  });

  it('caps the note at 280 bytes, counted as UTF-8', () => {
    expect(reviewable(closed(), 5, 'a'.repeat(280), 10).note).toHaveLength(280);
    expect(() => reviewable(closed(), 5, 'a'.repeat(281), 10)).toThrow(/280 bytes/);
    expect(reviewable(closed(), 5, 'é'.repeat(140), 10).note).toHaveLength(140);
    expect(() => reviewable(closed(), 5, 'é'.repeat(141), 10)).toThrow(/280 bytes/);
    expect(() => reviewable(closed(), 5, 3 as never, 10)).toThrow(/text/);
  });

  it('holds at the end of the review window and fails one second past it', () => {
    expect(() => reviewable(closed({ reviewBy: 1000 }), 5, '', 1000)).not.toThrow();
    expect(() => reviewable(closed({ reviewBy: 1000 }), 5, '', 1001)).toThrow(/review window has closed/);
  });

  it('refuses a second Review', () => {
    const review = { score: 5, note: '', reviewedAt: 1, txHash: '0x1' as Hex };
    expect(() => reviewable(closed({ review, reviewBy: null }), 5, '', 10)).toThrow(/already reviewed/);
  });
});
