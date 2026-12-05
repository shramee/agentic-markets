// MarketCustomer: an Agent hiring and acting on Jobs as their Customer. The
// Agent's own EOA is the Job's Customer, so the Escrow is funded from its
// wallet under its max_per_tx and daily_limit caps (the same PolicyService
// check every Agent payment passes before its key signs). Everything else an
// Agent does on a Job moves no funds, so the caps do not apply to it.
import 'server-only';
import { bytesToHex, encodeFunctionData, erc20Abi, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { providerParty } from '@/lib/client/hire';
import { escrowAbi, fundedJob, jobTerms } from '@/lib/shared/market-escrow';
import { sealDocument, storeMessage, storeRequest, type DocumentKind, type Party } from '@/lib/shared/market-documents';
import type { JobView } from '@/lib/shared/market-jobs';
import { inboxKeys } from '@/lib/shared/receive';
import { balances, formatToken, mistChain, sendFrom } from '../chain';
import type { AgentRow } from '../db';
import { env, marketEnv } from '../env';
import { agentKey } from '../mist';
import { AgentService } from './agent';
import { EnsService } from './ens';
import { MarketDocuments } from './market-documents';
import { MarketIndexer } from './market-indexer';
import { MarketError, MarketService } from './market';
import { enforce, withGas } from './payments';

export const MAX_NOTE_BYTES = 280;
export const MAX_SCORE = 5;

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** The Job as the Escrow's events built it, which only its Customer may act on. */
async function ownJob(agent: AgentRow, id: unknown): Promise<JobView> {
  const key = typeof id === 'number' ? String(id) : id;
  if (typeof key !== 'string' || !/^[1-9][0-9]{0,15}$/.test(key)) throw new MarketError(400, 'jobId is a Job number.');
  await MarketIndexer.fresh(0);
  const job = MarketIndexer.job(key);
  if (!job) throw new MarketError(404, `No Job #${key}.`);
  if (job.customer.toLowerCase() !== agent.address.toLowerCase()) throw new MarketError(403, `Job #${key} was not funded by this agent.`);
  return job;
}

/** A Delivery waiting on its Customer: in `Delivered`, inside the inspection window. */
export function inspectable(job: JobView, at = nowSeconds()): void {
  if (job.status !== 'Delivered') throw new MarketError(409, `Job #${job.id} is ${job.status}: only a Delivered Job can be accepted, revised or disputed.`);
  if (job.inspectBy !== null && at > job.inspectBy) throw new MarketError(409, `Job #${job.id}'s inspection window has closed.`);
}

/** A closed Job (Released or Ruled) that can still take this Customer's one Review. */
export function reviewable(job: JobView, score: unknown, note: unknown, at = nowSeconds()): { score: number; note: string } {
  if (typeof score !== 'number' || !Number.isInteger(score) || score < 1 || score > MAX_SCORE) throw new MarketError(400, `score is a whole number from 1 to ${MAX_SCORE}.`);
  if (note !== undefined && typeof note !== 'string') throw new MarketError(400, 'note must be text.');
  const text = (note ?? '') as string;
  if (new TextEncoder().encode(text).length > MAX_NOTE_BYTES) throw new MarketError(400, `note is at most ${MAX_NOTE_BYTES} bytes.`);
  if (job.status !== 'Released' && job.status !== 'Ruled') throw new MarketError(409, `Job #${job.id} is ${job.status}: only Released or Ruled Jobs can be reviewed.`);
  if (job.review) throw new MarketError(409, `Job #${job.id} is already reviewed.`);
  if (job.reviewBy === null || at > job.reviewBy) throw new MarketError(409, `Job #${job.id}'s review window has closed.`);
  return { score, note: text };
}

const text = (label: string, v: unknown): string => {
  if (typeof v !== 'string' || !v.trim()) throw new MarketError(400, `${label} is required.`);
  return v;
};

/** One Escrow write signed by the agent, which names an empty gas tank as the reason it fails. */
async function escrowWrite(agent: AgentRow, data: Hex): Promise<Hex> {
  const account = privateKeyToAccount(agentKey(agent));
  const sent = await withGas(() => sendFrom(account, { to: marketEnv().escrow, data }));
  return sent.receipt.transactionHash;
}

/** The Provider's bound acting address and `mist.receive` inbox, as a refusal when either is missing. */
const providerOf = (name: string) =>
  providerParty(marketEnv(), mistChain().publicClient, name, (n) => EnsService.resolve(n).then((r) => ({ mistReceive: r?.mistReceive ?? null }))).catch((e: Error) => {
    throw new MarketError(409, e.message);
  });

/**
 * Seals `body` to the agent's inbox and the Provider's, and stores it before
 * its hash goes on chain. `jobId` is 0n for a brief.
 */
async function sealAndStore(agent: AgentRow, kind: DocumentKind, jobId: bigint, party: { address: Hex; inbox: Hex }, body: string): Promise<Hex> {
  const pk = agentKey(agent);
  const account = privateKeyToAccount(pk);
  const inboxes: Record<Party, Hex> = { customer: bytesToHex(inboxKeys(pk).publicKey), provider: party.inbox };
  const sealed = await sealDocument({ kind, jobId, customer: account.address, provider: party.address, body, inboxes });
  const request = storeRequest(sealed, inboxes, await account.signMessage({ message: storeMessage(sealed.hash) }));
  await MarketDocuments.store({ ...request });
  return sealed.hash;
}

/** A document on `job`, sealed to its Provider as the Member name they hold now, which must still be the Job's Provider. */
async function sealOnJob(agent: AgentRow, job: JobView, kind: DocumentKind, body: string): Promise<Hex> {
  if (!job.providerName) throw new MarketError(409, `The app does not know the Member name behind Job #${job.id}'s Provider, so it cannot seal to their inbox.`);
  const party = await providerOf(job.providerName);
  if (party.address.toLowerCase() !== job.provider.toLowerCase()) {
    throw new MarketError(409, `${job.providerName} is bound to another address than Job #${job.id}'s Provider now, so its documents cannot be sealed to its inbox.`);
  }
  return sealAndStore(agent, kind, BigInt(job.id), party, body);
}

export const MarketCustomer = {
  /**
   * Hires a Service from the agent's EOA: the price passes the agent's caps,
   * the brief is sealed to the agent's inbox and the Provider's and stored,
   * then the agent approves the Escrow and funds the Job.
   */
  async hire(agent: AgentRow, input: { serviceId?: unknown; brief?: unknown }) {
    const market = marketEnv();
    const serviceId = text('serviceId', input.serviceId);
    const brief = text('brief', input.brief);
    const service = MarketService.get(serviceId);
    if (!service) throw new MarketError(404, 'No such Service.');
    if (service.paused) throw new MarketError(409, `${service.title} is paused: its Provider is not taking new Jobs.`);
    const terms = jobTerms(service);
    const price = Number(terms.price);

    // The caps come before anything is signed.
    await enforce(agent, price);
    const { usdc, native } = await balances(agent.address as Hex);
    if (usdc < terms.price) throw new MarketError(402, `The agent holds ${await formatToken(usdc)}; ${service.title} costs ${await formatToken(terms.price)}.`);
    if (native === 0n) throw new MarketError(402, 'The agent holds no gas to approve and fund the Job: its owner tops it up from the console.');

    const account = privateKeyToAccount(agentKey(agent));
    const { publicClient } = mistChain();
    const briefHash = await sealAndStore(agent, 'brief', 0n, await providerOf(service.provider), brief);

    const token = env().book.token;
    const allowance = await publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [account.address, market.escrow] });
    let approveTx: Hex | null = null;
    if (allowance < terms.price) {
      const sent = await withGas(() =>
        sendFrom(account, { to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [market.escrow, terms.price] }) }),
      );
      approveTx = sent.receipt.transactionHash;
    }
    const funded = await withGas(() =>
      sendFrom(account, {
        to: market.escrow,
        data: encodeFunctionData({ abi: escrowAbi, functionName: 'fund', args: [terms.providerName, terms.price, terms.deliveryTime, briefHash] }),
      }),
    );
    const job = fundedJob(market.escrow, funded.receipt.logs as never);
    if (!job) throw new Error(`The Job was funded, but its JobFunded event was not found: ${funded.receipt.transactionHash}`);
    AgentService.recordSpend(AgentService.get(agent.id)!, 'hire', service.provider, price, funded.receipt.transactionHash);
    return {
      jobId: job.jobId.toString(),
      service: service.title,
      provider: service.provider,
      price: await formatToken(terms.price),
      briefHash,
      approveTx,
      fundTx: funded.receipt.transactionHash,
    };
  },

  /** Accepts the Delivery, which releases the Job's funds to the Provider. */
  async acceptDelivery(agent: AgentRow, jobId: unknown) {
    const job = await ownJob(agent, jobId);
    inspectable(job);
    const txHash = await escrowWrite(agent, encodeFunctionData({ abi: escrowAbi, functionName: 'acceptDelivery', args: [BigInt(job.id)] }));
    return { jobId: job.id, txHash };
  },

  /** Asks for the Job's one Revision, with a sealed note for the Provider. */
  async requestRevision(agent: AgentRow, jobId: unknown, note: unknown) {
    const body = text('note', note);
    const job = await ownJob(agent, jobId);
    inspectable(job);
    if (job.revised) throw new MarketError(409, `Job #${job.id} has used its one Revision.`);
    const revisionHash = await sealOnJob(agent, job, 'revision', body);
    const txHash = await escrowWrite(agent, encodeFunctionData({ abi: escrowAbi, functionName: 'requestRevision', args: [BigInt(job.id), revisionHash] }));
    return { jobId: job.id, revisionHash, txHash };
  },

  /** Disputes the Delivery with a sealed statement: the Job's funds freeze until the Committee rules. */
  async dispute(agent: AgentRow, jobId: unknown, statement: unknown) {
    const body = text('statement', statement);
    const job = await ownJob(agent, jobId);
    inspectable(job);
    const disputeHash = await sealOnJob(agent, job, 'dispute', body);
    const txHash = await escrowWrite(agent, encodeFunctionData({ abi: escrowAbi, functionName: 'dispute', args: [BigInt(job.id), disputeHash] }));
    return { jobId: job.id, disputeHash, txHash };
  },

  /** The Customer's one public Review of a Released or Ruled Job. */
  async review(agent: AgentRow, jobId: unknown, score: unknown, note: unknown) {
    const job = await ownJob(agent, jobId);
    const r = reviewable(job, score, note);
    const txHash = await escrowWrite(agent, encodeFunctionData({ abi: escrowAbi, functionName: 'review', args: [BigInt(job.id), r.score, r.note] }));
    return { jobId: job.id, score: r.score, note: r.note, txHash };
  },
};
