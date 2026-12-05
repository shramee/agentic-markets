// A Customer follows their Jobs from the Treasury's one-time Customer keys.
// Each key acts on its own Job with the gas it received at hire: it accepts a
// Delivery, asks for a Revision, opens a Dispute, reclaims a Job the Provider
// missed and leaves a Review. Revision notes and Dispute statements are sealed
// to the key's inbox and the Provider's, stored first, and their hash goes on
// chain.
import { bytesToHex, createWalletClient, erc20Abi, http, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { chainOf, type PublicConfig } from '@/lib/shared/config';
import { FUNDED_NONCE } from '@/lib/shared/customer-key';
import { MAX_NOTE_BYTES, escrowAbi, escrowJob, type EscrowJob, type EscrowWindows } from '@/lib/shared/market-escrow';
import { openDocument, sealDocument, storeMessage, storeRequest, type DocumentKind, type JobDocumentView, type Party } from '@/lib/shared/market-documents';
import { inboxKeys } from '@/lib/shared/receive';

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
  job: EscrowJob;
  key: SpentKey;
  /** The key's TestUSDC (refunds land here) and native gas, in base units and wei. */
  usdc: bigint;
  native: bigint;
}

export interface CustomerJobs {
  jobs: CustomerJob[];
  windows: EscrowWindows;
  /** Latest block time, the clock the Escrow's windows run on. */
  now: bigint;
}

/**
 * The Customer's keys that have funded a Job. Keys are derived in order, so
 * the first that has not sent its approve and fund ends the list.
 */
export async function spentKeys(keyOf: (index: number) => Hex, pub: PublicClient): Promise<SpentKey[]> {
  const keys: SpentKey[] = [];
  for (let index = 0; ; index++) {
    const privateKey = keyOf(index);
    const account = privateKeyToAccount(privateKey);
    if ((await pub.getTransactionCount({ address: account.address })) < FUNDED_NONCE) return keys;
    keys.push({ index, privateKey, account });
  }
}

export async function escrowWindows(market: Market, pub: PublicClient): Promise<EscrowWindows> {
  const read = (functionName: 'acceptWindow' | 'inspectionWindow' | 'responseWindow' | 'REVIEW_WINDOW') => pub.readContract({ address: market.escrow, abi: escrowAbi, functionName });
  const [accept, inspection, response, review] = await Promise.all([read('acceptWindow'), read('inspectionWindow'), read('responseWindow'), read('REVIEW_WINDOW')]);
  return { accept, inspection, response, review };
}

/**
 * Every Job funded by one of the Customer's keys, newest first. The Escrow's
 * Jobs are read directly and matched to the keys; the Job index's
 * `GET /api/market/jobs?customer=<address>` can replace the scan.
 */
export async function customerJobs(config: PublicConfig, pub: PublicClient, keyOf: (index: number) => Hex): Promise<CustomerJobs> {
  const market = config.market;
  if (!market) throw new Error('The marketplace is not deployed on this chain.');
  const keys = await spentKeys(keyOf, pub);
  const byAddress = new Map(keys.map((k) => [k.account.address.toLowerCase(), k]));
  const [count, windows, block] = await Promise.all([
    pub.readContract({ address: market.escrow, abi: escrowAbi, functionName: 'jobCount' }),
    escrowWindows(market, pub),
    pub.getBlock(),
  ]);
  const mine: { id: bigint; job: EscrowJob; key: SpentKey }[] = [];
  if (keys.length > 0) {
    const ids = Array.from({ length: Number(count) }, (_, i) => BigInt(i + 1));
    for (let at = 0; at < ids.length; at += 12) {
      const page = await Promise.all(
        ids.slice(at, at + 12).map(async (id) => escrowJob(await pub.readContract({ address: market.escrow, abi: escrowAbi, functionName: 'getJob', args: [id] }))),
      );
      page.forEach((job, i) => {
        const key = byAddress.get(job.customer.toLowerCase());
        if (key) mine.push({ id: ids[at + i], job, key });
      });
    }
  }
  const jobs = await Promise.all(
    mine.map(async (m): Promise<CustomerJob> => {
      const [usdc, native] = await Promise.all([
        pub.readContract({ address: config.book.token, abi: erc20Abi, functionName: 'balanceOf', args: [m.key.account.address] }),
        pub.getBalance({ address: m.key.account.address }),
      ]);
      return { ...m, usdc, native };
    }),
  );
  return { jobs: jobs.sort((a, b) => (a.id < b.id ? 1 : -1)), windows, now: block.timestamp };
}

/** The documents of a Job the Customer key can open. */
export interface JobDocuments {
  /** Plain bodies by kind, for the documents that opened and hash to the Job's on-chain field. */
  bodies: Partial<Record<'brief' | 'revision' | 'delivery' | 'dispute', string>>;
  /** The Provider's inbox key: from its latest document on the Job, else the brief's. */
  providerInbox: Hex | null;
}

/** Reads the Job's brief, Revision note, Delivery and Dispute statement and opens each with the key's inbox. */
export async function readJobDocuments(api: <T>(path: string) => Promise<T>, c: CustomerJob): Promise<JobDocuments> {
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
  const fields: [DocumentKind, Hex][] = [
    ['brief', job.briefHash],
    ['revision', job.revisionHash],
    ['delivery', job.deliveryHash],
    ['dispute', job.disputeHash],
  ];
  const bodies: JobDocuments['bodies'] = {};
  for (const [kind, hash] of fields) {
    if (/^0x0+$/.test(hash)) continue;
    const doc = kind === 'brief' ? brief : documents.find((d) => d.hash.toLowerCase() === hash.toLowerCase() && d.kind === kind);
    const opened = doc && (await openDocument(inbox.secretKey, doc.envelopes.customer, kind, hash));
    if (opened) bodies[kind as keyof JobDocuments['bodies']] = opened.body;
  }
  const latest = [...documents].reverse().find((d) => d.author === 'provider') ?? brief;
  return { bodies, providerInbox: latest?.inboxes.provider ?? null };
}

export const ACTION_STAGES = { seal: 'Sealing the note', send: 'Sending from the Customer key' } as const;

/** What a Customer action needs from the app. */
export interface ActionContext {
  config: PublicConfig;
  pub: PublicClient;
  /** Stores a sealed document through `POST /api/market/documents`. */
  store: (request: ReturnType<typeof storeRequest>) => Promise<unknown>;
  step: (stage: string) => void;
}

async function send(ctx: ActionContext, market: Market, c: CustomerJob, call: { functionName: string; args: readonly unknown[] }): Promise<Hex> {
  ctx.step(ACTION_STAGES.send);
  const wallet = createWalletClient({ account: c.key.account, chain: chainOf(ctx.config), transport: http(ctx.config.rpcUrl) });
  const hash = await wallet.writeContract({ address: market.escrow, abi: escrowAbi, ...call } as Parameters<typeof wallet.writeContract>[0]);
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
  const sealed = await sealDocument({ kind, jobId: c.id, customer: c.job.customer, provider: c.job.provider, body, inboxes });
  await ctx.store(storeRequest(sealed, inboxes, await c.key.account.signMessage({ message: storeMessage(sealed.hash) })));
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
