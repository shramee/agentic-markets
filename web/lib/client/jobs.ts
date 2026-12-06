// A Customer follows their Jobs from the Treasury's one-time Customer keys.
// Each key acts on its own Job with the gas it received at hire: it accepts a
// Delivery, asks for a Revision, opens a Dispute, reclaims a Job the Provider
// missed and leaves a Review. Revision notes and Dispute statements are sealed
// to the key's inbox and the Provider's, stored first, and their hash goes on
// chain.
import { bytesToHex, createWalletClient, erc20Abi, http, type Hex, type PublicClient, type WalletClient } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { chainOf, type PublicConfig } from '@/lib/shared/config';
import { MAX_NOTE_BYTES, escrowAbi } from '@/lib/shared/market-escrow';
import type { JobView } from '@/lib/shared/market-jobs';
import { openDocument, sealAndStoreDocument, type DocumentKind, type JobDocumentView, type Party, type StoreDocumentRequest } from '@/lib/shared/market-documents';
import { inboxKeys, type MistReceive } from '@/lib/shared/receive';
import { sendAfterPrevious } from './chain';
import { firstUnspentKey, type SpentStore } from './customer-keys';

type Market = NonNullable<PublicConfig['market']>;

/** One of the Customer's keys that has funded a Job. */
export interface SpentKey {
  index: number;
  privateKey: Hex;
  account: PrivateKeyAccount;
}

/** A Job of this Customer with the key that acts on it and what the key holds. */
export interface CustomerJob {
  id: bigint;
  job: JobView;
  key: SpentKey;
  /** The key's TestUSDC (refunds land here) and native gas, in base units and wei. */
  usdc: bigint;
  native: bigint;
}

export interface CustomerJobs {
  jobs: CustomerJob[];
  /** Latest block time in unix seconds, the clock the Escrow's windows run on. */
  now: number;
}

/**
 * The Customer's keys that have funded a Job. Keys are derived in order, so
 * the first that has not sent its approve and fund ends the list; the keys
 * before it are re-derived, with no chain read for the ones `store` remembers.
 */
export async function spentKeys(keyOf: (index: number) => Hex, pub: PublicClient, store?: SpentStore): Promise<SpentKey[]> {
  const { index: next } = await firstUnspentKey(keyOf, pub, store);
  return Array.from({ length: next }, (_, index) => {
    const privateKey = keyOf(index);
    return { index, privateKey, account: privateKeyToAccount(privateKey) };
  });
}

/**
 * Every Job funded by one of the Customer's keys, newest first, from the Job
 * index (`GET /api/market/jobs?customer=<address>`), with what each key holds.
 */
export async function customerJobs(
  config: PublicConfig,
  pub: PublicClient,
  keyOf: (index: number) => Hex,
  api: <T>(path: string) => Promise<T>,
  store?: SpentStore,
): Promise<CustomerJobs> {
  if (!config.market) throw new Error('The marketplace is not deployed on this chain.');
  const [keys, block] = await Promise.all([spentKeys(keyOf, pub, store), pub.getBlock()]);
  const perKey = await Promise.all(
    keys.map(async (key) => {
      const [{ jobs }, usdc, native] = await Promise.all([
        api<{ jobs: JobView[] }>(`/api/market/jobs?customer=${key.account.address}&limit=200`),
        pub.readContract({ address: config.book.token, abi: erc20Abi, functionName: 'balanceOf', args: [key.account.address] }),
        pub.getBalance({ address: key.account.address }),
      ]);
      return jobs.map((job): CustomerJob => ({ id: BigInt(job.id), job, key, usdc, native }));
    }),
  );
  return { jobs: perKey.flat().sort((a, b) => (a.id < b.id ? 1 : -1)), now: Number(block.timestamp) };
}

export type DocumentProblem = 'missing' | 'unreadable';

/** The documents of a Job the Customer key can open. */
export interface JobDocuments {
  /** Plain bodies by kind, for the documents that opened and hash to the Job's on-chain field. */
  bodies: Partial<Record<'brief' | 'revision' | 'delivery' | 'dispute', string>>;
  /** Why a document the Job's on-chain field names did not open: not stored, or stored but not this key's or not matching its hash. */
  problems: Partial<Record<'brief' | 'revision' | 'delivery' | 'dispute', DocumentProblem>>;
  /** The Provider's inbox key: from a document the Job's on-chain Delivery or response hash names, else their Member name's `mist.receive`. */
  providerInbox: Hex | null;
}

/** What the reads need from the app: its API, and the Escrow's Provider name lookup. */
export type Api = <T>(path: string) => Promise<T>;

/**
 * Reads the Job's brief, Revision note, Delivery and Dispute statement and
 * opens each with the key's inbox. The Provider's inbox is taken only from a
 * stored document whose hash the Job records (`deliveryHash`, `responseHash`),
 * since anyone naming the Job's parties can store others; without one it is
 * the Member name's `mist.receive` inbox.
 */
export async function readJobDocuments(api: Api, c: CustomerJob): Promise<JobDocuments> {
  const { job, id, key } = c;
  const inbox = inboxKeys(key.privateKey);
  const q = new URLSearchParams({ job: id.toString(), customer: job.customer, provider: job.provider });
  const [{ documents }, brief] = await Promise.all([
    api<{ documents: JobDocumentView[] }>(`/api/market/documents?${q}`),
    api<{ document: JobDocumentView }>(`/api/market/documents/${job.briefHash}`).then(
      (r) => r.document,
      () => null,
    ),
  ]);
  const byHash = (kind: DocumentKind, hash: Hex) => (kind === 'brief' ? brief : documents.find((d) => d.kind === kind && d.hash.toLowerCase() === hash.toLowerCase())) ?? null;
  const fields: ['brief' | 'revision' | 'delivery' | 'dispute', Hex | null][] = [
    ['brief', job.briefHash],
    ['revision', job.revisionHash],
    ['delivery', job.deliveryHash],
    ['dispute', job.disputeHash],
  ];
  const bodies: JobDocuments['bodies'] = {};
  const problems: JobDocuments['problems'] = {};
  for (const [kind, hash] of fields) {
    if (!hash) continue;
    const doc = byHash(kind, hash);
    if (!doc) {
      problems[kind] = 'missing';
      continue;
    }
    const opened = await openDocument(inbox.secretKey, doc.envelopes.customer, kind, hash);
    if (opened) bodies[kind] = opened.body;
    else problems[kind] = 'unreadable';
  }
  const named = [job.responseHash && byHash('response', job.responseHash), job.deliveryHash && byHash('delivery', job.deliveryHash)].find((d) => d);
  let providerInbox: Hex | null = named ? named.inboxes.provider : null;
  if (!providerInbox && job.providerName) {
    const r = await api<{ mistReceive: MistReceive | null }>(`/api/ens/resolve/${encodeURIComponent(job.providerName)}`).catch(() => null);
    providerInbox = r?.mistReceive?.inbox ?? null;
  }
  return { bodies, problems, providerInbox };
}

export const ACTION_STAGES = { seal: 'Sealing the note', send: 'Sending from the Customer key' } as const;

/** What a Customer action needs from the app. */
export interface ActionContext {
  config: PublicConfig;
  pub: PublicClient;
  /** Stores a sealed document through `POST /api/market/documents`. */
  store: (request: StoreDocumentRequest) => Promise<unknown>;
  step: (stage: string) => void;
  /** The wallet a Customer key signs and sends with. */
  wallet?: (account: PrivateKeyAccount) => Pick<WalletClient, 'writeContract'>;
}

async function send(ctx: ActionContext, market: Market, c: CustomerJob, call: { functionName: string; args: readonly unknown[] }): Promise<Hex> {
  ctx.step(ACTION_STAGES.send);
  const wallet = (ctx.wallet ?? ((account) => createWalletClient({ account, chain: chainOf(ctx.config), transport: http(ctx.config.rpcUrl) })))(c.key.account);
  const hash = await sendAfterPrevious(() => wallet.writeContract({ address: market.escrow, abi: escrowAbi, ...call } as never));
  const receipt = await ctx.pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== 'success') throw new Error(`Transaction reverted: ${hash}`);
  return hash;
}

const marketOf = (ctx: ActionContext) => {
  if (!ctx.config.market) throw new Error('The marketplace is not deployed on this chain.');
  return ctx.config.market;
};

export const acceptDelivery = (ctx: ActionContext, c: CustomerJob) => send(ctx, marketOf(ctx), c, { functionName: 'acceptDelivery', args: [c.id] });

/** Takes the price back from a Job the Provider never accepted or delivered. */
export const reclaim = (ctx: ActionContext, c: CustomerJob) => send(ctx, marketOf(ctx), c, { functionName: 'reclaim', args: [c.id] });

export async function review(ctx: ActionContext, c: CustomerJob, score: number, note: string): Promise<Hex> {
  if (!Number.isInteger(score) || score < 1 || score > 5) throw new Error('A score is 1 to 5.');
  if (new TextEncoder().encode(note).length > MAX_NOTE_BYTES) throw new Error(`A note is at most ${MAX_NOTE_BYTES} bytes.`);
  return send(ctx, marketOf(ctx), c, { functionName: 'review', args: [c.id, score, note] });
}

/** Seals `body` as a Revision note or Dispute statement, stores it signed by the key, and returns its hash. */
async function sealNote(ctx: ActionContext, c: CustomerJob, kind: 'revision' | 'dispute', body: string, providerInbox: Hex | null): Promise<Hex> {
  if (!providerInbox) throw new Error("The Provider's inbox key is not on file, so the note cannot be sealed to them.");
  ctx.step(ACTION_STAGES.seal);
  const inboxes: Record<Party, Hex> = { customer: bytesToHex(inboxKeys(c.key.privateKey).publicKey), provider: providerInbox };
  const sealed = await sealAndStoreDocument({
    kind,
    jobId: c.id,
    customer: c.job.customer,
    provider: c.job.provider,
    body,
    inboxes,
    signMessage: (message) => c.key.account.signMessage({ message }),
    store: ctx.store,
  });
  return sealed.hash;
}

export async function requestRevision(ctx: ActionContext, c: CustomerJob, note: string, providerInbox: Hex | null): Promise<Hex> {
  const hash = await sealNote(ctx, c, 'revision', note, providerInbox);
  return send(ctx, marketOf(ctx), c, { functionName: 'requestRevision', args: [c.id, hash] });
}

export async function openDispute(ctx: ActionContext, c: CustomerJob, statement: string, providerInbox: Hex | null): Promise<Hex> {
  const hash = await sealNote(ctx, c, 'dispute', statement, providerInbox);
  return send(ctx, marketOf(ctx), c, { functionName: 'dispute', args: [c.id, hash] });
}
