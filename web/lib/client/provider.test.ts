import { describe, expect, it } from 'vitest';
import { bytesToHex, recoverMessageAddress, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';
import type { PublicConfig } from '@/lib/shared/config';
import { escrowAbi } from '@/lib/shared/market-escrow';
import type { ServiceView } from '@/lib/shared/market';
import { openDocument, sealDocument, storeMessage, type JobDocumentView, type StoreDocumentRequest } from '@/lib/shared/market-documents';
import type { JobView } from '@/lib/shared/market-jobs';
import { inboxKeys } from '@/lib/shared/receive';
import { memberAddress, memberKey } from './identity';
import { MarketApiError } from './market';
import { chainTime, documentStore, humanProvider, humanSigner, type MarketCall } from './provider';

const escrow: Hex = '0xe9F6140518Ea97C86f2Cc36c710A2e6abF946f81';
const config = { chainId: 296, rpcUrl: 'http://rpc', market: { escrow } } as unknown as PublicConfig;
const secret = '123456789012345678901234567890';
const memberPk = memberKey(secret);
const member = memberAddress(secret);
const inbox = inboxKeys(secret);
const customerPk = generatePrivateKey();
const customer = privateKeyToAddress(customerPk);
const customerInbox = inboxKeys(customerPk);
const inboxes = { customer: bytesToHex(customerInbox.publicKey), provider: bytesToHex(inbox.publicKey) };
const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex;

const service: ServiceView = {
  id: '1',
  provider: 'alice.agent.mistcash.eth',
  title: 'Summaries',
  description: 'd',
  tags: [],
  price: 2_000_000,
  deliveryHours: 24,
  briefInstructions: '',
  paused: false,
  createdAt: '',
  updatedAt: '',
};

const baseJob = (briefHash: Hex, over: Partial<JobView> = {}): JobView =>
  ({
    id: '3',
    status: 'Funded',
    providerName: service.provider,
    providerNamehash: hash(9),
    provider: member,
    customer,
    price: '2000000',
    deliveryTime: 86400,
    briefHash,
    fundedAt: 1000,
    acceptBy: 2000,
    deliverBy: null,
    deliveryHash: null,
    revisionHash: null,
    revised: false,
    disputeHash: null,
    responseHash: null,
    respondBy: null,
    ...over,
  }) as JobView;

function setup(opts: { blockTime?: number; reverts?: boolean } = {}) {
  const docs = new Map<string, JobDocumentView>();
  const written: { address: Hex; functionName: string; args: readonly unknown[] }[] = [];
  const stored: StoreDocumentRequest[] = [];
  let current: JobView;
  const pub = {
    getBlock: async () => ({ timestamp: BigInt(opts.blockTime ?? 1500) }),
    waitForTransactionReceipt: async () => ({ status: opts.reverts ? 'reverted' : 'success' }),
  };
  const signer = humanSigner({
    config,
    pub: pub as never,
    memberKey: memberPk,
    inbox,
    wallet: (account) => {
      expect(account.address).toBe(member);
      return {
        writeContract: async (call: never) => {
          written.push(call);
          return hash(100 + written.length);
        },
      } as never;
    },
  });
  const call: MarketCall = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    if (init?.method === 'POST') {
      const req = JSON.parse(init.body as string) as StoreDocumentRequest;
      stored.push(req);
      docs.set(req.hash, { ...req, author: 'provider', revealed: false, createdAt: '' });
      return {} as T;
    }
    const doc = docs.get(path.split('/').pop()!);
    if (!doc) throw new MarketApiError(404, 'No such document.');
    return { document: doc } as T;
  };
  const provider = humanProvider({
    signer,
    store: documentStore(call),
    pub: pub as never,
    jobOf: async () => current,
    services: () => [service],
    format: (u) => `${Number(u) / 1e6} USDC`,
  });
  return {
    docs,
    written,
    stored,
    signer,
    provider,
    setJob: (j: JobView) => (current = j),
    storeBrief: async () => {
      const brief = await sealDocument({ kind: 'brief', jobId: 0n, customer, provider: member, body: 'Summarize the paper.', inboxes });
      docs.set(brief.hash, { hash: brief.hash, kind: 'brief', jobId: '0', customer, provider: member, author: 'customer', inboxes, envelopes: brief.envelopes, revealed: false, createdAt: '' });
      return brief;
    },
  };
}

describe('humanSigner', () => {
  it('acts as the Member key with the Treasury inbox', async () => {
    const { signer } = setup();
    expect(signer.address).toBe(member);
    expect(signer.inbox).toBe(inbox);
    const sig = await signer.signMessage('hello');
    expect(await recoverMessageAddress({ message: 'hello', signature: sig })).toBe(member);
  });

  it('sends an Escrow write to the Escrow and returns its hash', async () => {
    const { signer, written } = setup();
    expect(await signer.writeEscrow('accept', [3n])).toBe(hash(101));
    expect(written).toEqual([{ address: escrow, abi: escrowAbi, functionName: 'accept', args: [3n] }]);
  });

  it('fails a reverted write', async () => {
    await expect(setup({ reverts: true }).signer.writeEscrow('accept', [3n])).rejects.toThrow(/reverted/);
  });
});

describe('documentStore', () => {
  it('reads a missing document as null and passes other failures on', async () => {
    const miss: MarketCall = async () => {
      throw new MarketApiError(404, 'No such document.');
    };
    const down: MarketCall = async () => {
      throw new MarketApiError(500, 'boom');
    };
    expect(await documentStore(miss).get(hash(1))).toBeNull();
    await expect(documentStore(down).get(hash(1))).rejects.toThrow('boom');
  });
});

describe('a human Provider runs a Job', () => {
  it('views the Job: terms match, brief opens, accept and decline are open', async () => {
    const h = setup();
    const brief = await h.storeBrief();
    h.setJob(baseJob(brief.hash));
    const v = await h.provider.view('3');
    expect(v.terms.ok).toBe(true);
    expect(v.actions.map((a) => a.action)).toEqual(['accept', 'decline']);
    expect(v.documents[0]).toMatchObject({ label: 'Brief', state: 'ok', body: 'Summarize the paper.' });
  });

  it('accepts from the Member key', async () => {
    const h = setup();
    h.setJob(baseJob((await h.storeBrief()).hash));
    expect((await h.provider.accept('3', false)).txHash).toBe(hash(101));
    expect(h.written).toMatchObject([{ functionName: 'accept', args: [3n] }]);
  });

  it('judges the window by chain time, not the browser clock', async () => {
    const h = setup({ blockTime: 2001 });
    h.setJob(baseJob((await h.storeBrief()).hash));
    expect((await h.provider.view('3')).actions).toEqual([]);
    await expect(h.provider.accept('3', false)).rejects.toMatchObject({ status: 409 });
    await expect(h.provider.decline('3')).rejects.toMatchObject({ status: 409 });
    expect(h.written).toEqual([]);
  });

  it('refuses mismatched terms until they are taken as they are', async () => {
    const h = setup();
    h.setJob(baseJob((await h.storeBrief()).hash, { price: '9' }));
    await expect(h.provider.accept('3', false)).rejects.toMatchObject({ status: 409 });
    await h.provider.accept('3', true);
    expect(h.written).toHaveLength(1);
  });

  it("refuses a Job that names another Provider's address", async () => {
    const h = setup();
    h.setJob(baseJob((await h.storeBrief()).hash, { provider: customer }));
    await expect(h.provider.accept('3', false)).rejects.toMatchObject({ status: 403 });
  });

  it('delivers: seals to both inboxes, signs the store with the Member key, then sends the hash', async () => {
    const h = setup();
    const brief = await h.storeBrief();
    h.setJob(baseJob(brief.hash, { status: 'Accepted', acceptBy: null, deliverBy: 5000 }));
    const r = await h.provider.deliver('3', 'Here it is.');
    expect(h.written).toMatchObject([{ functionName: 'deliver', args: [3n, r.deliveryHash] }]);
    const [req] = h.stored;
    expect(req.hash).toBe(r.deliveryHash);
    expect(req.inboxes).toEqual(inboxes);
    expect(await recoverMessageAddress({ message: storeMessage(req.hash), signature: req.signature })).toBe(member);
    // The Customer opens it with their own inbox.
    const opened = await openDocument(customerInbox.secretKey, req.envelopes.customer, 'delivery', req.hash);
    expect(opened?.body).toBe('Here it is.');
  });

  it('delivers again after a Revision and answers a Dispute', async () => {
    const h = setup();
    const brief = await h.storeBrief();
    h.setJob(baseJob(brief.hash, { status: 'Accepted', acceptBy: null, deliverBy: 5000, revised: true, revisionHash: hash(5) }));
    expect((await h.provider.view('3')).actions.map((a) => a.action)).toEqual(['deliver']);
    await h.provider.deliver('3', 'Second try.');
    h.setJob(baseJob(brief.hash, { status: 'Disputed', acceptBy: null, respondBy: 8000 }));
    const r = await h.provider.respond('3', 'The brief was met.');
    expect(h.written.map((w) => w.functionName)).toEqual(['deliver', 'respond']);
    expect(h.written[1].args).toEqual([3n, r.responseHash]);
  });
});

describe('chainTime', () => {
  it("is the latest block's timestamp in seconds", async () => {
    expect(await chainTime({ getBlock: async () => ({ timestamp: 1234n }) } as never)).toBe(1234);
  });
});
