import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bytesToHex, decodeFunctionData, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

// The real database, key encryption, document sealing and storage run; the
// chain, the index and the sends are stubbed, so the tests assert what the
// Agent's key signs, in what order, and what a Job's clocks allow.
vi.mock('server-only', () => ({}));
const ESCROW = '0xe9F6140518Ea97C86f2Cc36c710A2e6abF946f81';
vi.mock('../env', () => ({
  env: () => ({
    databasePath: ':memory:',
    keySecret: 'test-secret-test-secret-test-secret',
    chainId: 296,
    book: { reserve: '0x50B5C5B67B53DE0A0F756E7a63dB75a02d88DdbB', token: '0x246543ec5a18C7A309BBb1a487257F8FDC14d5fB' },
    ens: { parent: 'agent.mistcash.eth' },
    nativeSymbol: 'HBAR',
  }),
  marketEnv: () => ({ escrow: ESCROW, registry: '0x90B422447770672b32A48A294ED892B8371102A6' }),
}));
const chain = vi.hoisted(() => ({ sendFrom: vi.fn(), getBlock: vi.fn() }));
vi.mock('../chain', () => ({
  sendFrom: chain.sendFrom,
  mistChain: () => ({ publicClient: { getBlock: chain.getBlock } }),
  chainTime: async () => Number((await chain.getBlock()).timestamp),
  tokenInfo: async () => ({ decimals: 6, symbol: 'TestUSDC' }),
}));
vi.mock('../mist', async () => {
  const { decrypt } = await import('../secrets');
  return { agentKey: (a: { encrypted_private_key: string }) => decrypt(a.encrypted_private_key) };
});
const index = vi.hoisted(() => ({ fresh: vi.fn(), job: vi.fn(), jobs: vi.fn() }));
vi.mock('./market-indexer', () => ({ MarketIndexer: index }));

import { escrowAbi } from '../../shared/market-escrow';
import { sealAndStoreDocument } from '../../shared/market-documents';
import type { JobView } from '../../shared/market-jobs';
import { namehash } from '../../shared/names';
import { inboxKeys } from '../../shared/receive';
import { db, type AgentRow } from '../db';
import { encrypt } from '../secrets';
import { MarketDocuments } from './market-documents';
import { ProviderService } from './market-provider';

const NAME = 'bob.agent.mistcash.eth';
const agentPk = generatePrivateKey();
const agentAddress = privateKeyToAccount(agentPk).address;
const customerPk = generatePrivateKey();
const customer = privateKeyToAccount(customerPk);
const NOW = 1_800_000_000;

const agent = { id: 'a1', ens_subname: NAME, address: agentAddress, encrypted_private_key: encrypt(agentPk) } as AgentRow & { ens_subname: string };

const service = (price: number, hours: number) =>
  db()
    .prepare(
      `INSERT INTO services (id, provider, title, description, price, delivery_hours, brief_instructions, tags, paused, created_at, updated_at)
       VALUES (?, ?, 'Summarize a paper', 'Reads and summarizes.', ?, ?, 'Send the URL.', '[]', 0, 'now', 'now')`,
    )
    .run(crypto.randomUUID(), NAME, price, hours);

/** A brief from the Customer key, sealed to its inbox and the Agent's, stored the way the Hire panel stores it. */
async function storeBrief(body = 'Summarize the paper.') {
  const sealed = await sealAndStoreDocument({
    kind: 'brief',
    jobId: 0n,
    customer: customer.address,
    provider: agentAddress,
    body,
    inboxes: { customer: bytesToHex(inboxKeys(customerPk).publicKey), provider: bytesToHex(inboxKeys(agentPk).publicKey) },
    signMessage: (message) => customer.signMessage({ message }),
    store: (request) => MarketDocuments.store({ ...request }),
  });
  return sealed.hash;
}

const job = (briefHash: Hex, over: Partial<JobView> = {}): JobView =>
  ({
    id: '9',
    status: 'Funded',
    providerName: NAME,
    providerNamehash: namehash(NAME),
    provider: agentAddress,
    customer: customer.address,
    price: '2000000',
    deliveryTime: 86_400,
    briefHash,
    acceptBy: NOW + 100,
    deliverBy: null,
    revisionHash: null,
    deliveryHash: null,
    disputeHash: null,
    responseHash: null,
    ...over,
  }) as JobView;

const sent: { to: string; data: Hex; stored: number }[] = [];
const docCount = () => (db().prepare('SELECT count(*) AS n FROM job_documents').get() as { n: number }).n;
const call = (i: number) => decodeFunctionData({ abi: escrowAbi, data: sent[i].data });

async function refused(p: Promise<unknown>, status: number, message?: RegExp) {
  const e = (await p.then(
    () => null,
    (x: Error & { status?: number }) => x,
  )) as (Error & { status?: number }) | null;
  expect(e, 'expected a refusal').not.toBeNull();
  expect(e!.status).toBe(status);
  if (message) expect(e!.message).toMatch(message);
}

beforeEach(() => {
  db().exec('DELETE FROM services; DELETE FROM job_documents');
  sent.length = 0;
  chain.sendFrom.mockReset().mockImplementation(async (_account, tx: { to: string; data: Hex }) => {
    sent.push({ ...tx, stored: docCount() });
    return { hash: '0xaa', receipt: { transactionHash: `0x${String(sent.length).padStart(64, '0')}`, logs: [] } };
  });
  chain.getBlock.mockReset().mockResolvedValue({ timestamp: BigInt(NOW) });
  index.fresh.mockReset().mockResolvedValue(undefined);
  index.job.mockReset();
  index.jobs.mockReset().mockReturnValue([]);
});

describe('accept', () => {
  it('sends accept for a Job whose terms match a Service', async () => {
    service(2_000_000, 24);
    const { hash } = await storeBrief().then((h) => ({ hash: h }));
    const r = await ProviderService.accept(agent, job(hash), false);
    expect(r.txHash).toMatch(/^0x/);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(ESCROW);
    expect(call(0)).toMatchObject({ functionName: 'accept', args: [9n] });
  });

  it('refuses mismatched terms with a 409 naming both sides, and sends nothing', async () => {
    service(3_000_000, 24);
    await refused(ProviderService.accept(agent, job(await storeBrief()), false), 409, /price 2 TestUSDC on chain, 3 TestUSDC listed/);
    expect(sent).toEqual([]);
  });

  it('names acceptTerms in the refusal by default and leaves it out for an MCP caller', async () => {
    service(3_000_000, 24);
    const j = job(await storeBrief());
    await refused(ProviderService.accept(agent, j, false), 409, /acceptTerms/);
    const e = await ProviderService.accept(agent, j, false, false).catch((x: Error) => x);
    expect((e as Error).message).toMatch(/Decline it\.$/);
    expect((e as Error).message).not.toMatch(/acceptTerms/);
    expect(sent).toEqual([]);
  });

  it('refuses when the Agent lists no Service, sending nothing', async () => {
    await refused(ProviderService.accept(agent, job(await storeBrief()), false), 409, /list no Service/);
    expect(sent).toEqual([]);
  });

  it('accepts on the last second of the accept window and refuses one second later', async () => {
    service(2_000_000, 24);
    const j = job(await storeBrief(), { acceptBy: NOW });
    await ProviderService.accept(agent, j, false);
    expect(sent).toHaveLength(1);
    chain.getBlock.mockResolvedValue({ timestamp: BigInt(NOW + 1) });
    await refused(ProviderService.accept(agent, j, false), 409, /cannot be accepted now/);
    expect(sent).toHaveLength(1);
  });

  it('refuses a Job that is not Funded', async () => {
    service(2_000_000, 24);
    await refused(ProviderService.accept(agent, job(await storeBrief(), { status: 'Accepted', acceptBy: null, deliverBy: NOW + 50 }), false), 409);
    expect(sent).toEqual([]);
  });

  it("refuses another Provider's Job with a 403", async () => {
    service(2_000_000, 24);
    const other = privateKeyToAccount(generatePrivateKey()).address;
    await refused(ProviderService.accept(agent, job(await storeBrief(), { provider: other }), false), 403, /names 0x/);
    expect(sent).toEqual([]);
  });
});

describe('job and list', () => {
  it('404s a Job the index does not know', async () => {
    index.job.mockReturnValue(undefined);
    await refused(ProviderService.job('99'), 404);
    expect(index.fresh).toHaveBeenCalledWith(0);
  });

  it('lists the Agent Jobs with the brief opened, the terms check and the open actions', async () => {
    service(2_000_000, 24);
    const j = job(await storeBrief('Summarize the paper.'));
    index.jobs.mockReturnValue([j]);
    const [view] = await ProviderService.list(agent, { statuses: ['Funded'], limit: 5 });
    expect(index.jobs).toHaveBeenCalledWith({ provider: namehash(NAME), statuses: ['Funded'], limit: 5, offset: 0 });
    expect(view.terms.ok).toBe(true);
    expect(view.actions.map((a) => a.action)).toEqual(['accept', 'decline']);
    expect(view.documents).toMatchObject([{ label: 'Brief', state: 'ok', body: 'Summarize the paper.' }]);
  });

  it('opens a Revision note and a Dispute statement the Customer sealed to the Agent', async () => {
    service(2_000_000, 24);
    const seal = async (kind: 'revision' | 'dispute', body: string) =>
      (await sealAndStoreDocument({
        kind,
        jobId: 9n,
        customer: customer.address,
        provider: agentAddress,
        body,
        inboxes: { customer: bytesToHex(inboxKeys(customerPk).publicKey), provider: bytesToHex(inboxKeys(agentPk).publicKey) },
        signMessage: (message) => customer.signMessage({ message }),
        store: (request) => MarketDocuments.store({ ...request }),
      })).hash;
    const j = job(await storeBrief(), { status: 'Disputed', acceptBy: null, revisionHash: await seal('revision', 'Add sources.'), disputeHash: await seal('dispute', 'No sources.'), respondBy: NOW + 10 });
    index.jobs.mockReturnValue([j]);
    const [view] = await ProviderService.list(agent);
    expect(view.documents.map((d) => [d.label, d.state, d.body])).toEqual([
      ['Brief', 'ok', 'Summarize the paper.'],
      ['Revision note', 'ok', 'Add sources.'],
      ['Dispute statement', 'ok', 'No sources.'],
    ]);
  });

  it('returns one Job by number and 404s one of another Provider', async () => {
    service(2_000_000, 24);
    const brief = await storeBrief();
    index.job.mockReturnValue(job(brief));
    expect(await ProviderService.list(agent, { jobId: '9' })).toHaveLength(1);
    index.job.mockReturnValue(job(brief, { provider: privateKeyToAccount(generatePrivateKey()).address }));
    await refused(ProviderService.list(agent, { jobId: '9' }), 404, /has no Job #9/);
  });
});

describe('decline', () => {
  it('sends decline on the last second and refuses one second later', async () => {
    const j = job(await storeBrief(), { acceptBy: NOW });
    await ProviderService.decline(agent, j);
    expect(call(0)).toMatchObject({ functionName: 'decline', args: [9n] });
    chain.getBlock.mockResolvedValue({ timestamp: BigInt(NOW + 1) });
    await refused(ProviderService.decline(agent, j), 409);
    expect(sent).toHaveLength(1);
  });
});

describe('deliver', () => {
  const accepted = async (deliverBy = NOW + 100) => job(await storeBrief(), { status: 'Accepted', acceptBy: null, deliverBy });

  it("stores the Delivery sealed to the brief's Customer inbox and the Agent's, then sends its hash", async () => {
    const j = await accepted();
    const before = docCount();
    const r = await ProviderService.deliver(agent, j, 'The summary.');
    expect(sent).toHaveLength(1);
    expect(sent[0].stored).toBe(before + 1); // stored before deliver was sent
    expect(call(0)).toMatchObject({ functionName: 'deliver', args: [9n, r.deliveryHash] });
    const doc = MarketDocuments.get(r.deliveryHash)!;
    expect(doc.kind).toBe('delivery');
    expect(doc.author).toBe('provider');
    expect(doc.inboxes).toEqual({ customer: bytesToHex(inboxKeys(customerPk).publicKey), provider: bytesToHex(inboxKeys(agentPk).publicKey) });
  });

  it('delivers on the last second and stores nothing one second later', async () => {
    const j = await accepted(NOW);
    await ProviderService.deliver(agent, j, 'On time.');
    const stored = docCount();
    chain.getBlock.mockResolvedValue({ timestamp: BigInt(NOW + 1) });
    await refused(ProviderService.deliver(agent, j, 'Late.'), 409, /cannot be delivered now/);
    expect(docCount()).toBe(stored);
    expect(sent).toHaveLength(1);
  });

  it('refuses an empty delivery, a Job of another Provider and a Funded Job, sending nothing', async () => {
    const j = await accepted();
    await refused(ProviderService.deliver(agent, j, '  '), 400);
    await refused(ProviderService.deliver(agent, { ...j, provider: privateKeyToAccount(generatePrivateKey()).address }, 'x'), 403);
    await refused(ProviderService.deliver(agent, { ...j, status: 'Funded', deliverBy: null, acceptBy: NOW + 10 }, 'x'), 409);
    expect(sent).toEqual([]);
    expect(docCount()).toBe(1); // the brief only
  });

  it('cannot seal when the brief is not stored', async () => {
    const j = await accepted();
    db().exec('DELETE FROM job_documents');
    await refused(ProviderService.deliver(agent, j, 'x'), 409, /no Customer inbox/);
    expect(sent).toEqual([]);
  });
});
