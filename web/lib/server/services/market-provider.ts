// ProviderJobs: a Provider Agent works its Jobs. The Agent's EOA signs the
// Escrow calls (accept, decline, deliver) like any payment it makes, and its
// inbox key opens the briefs sealed to it. A Delivery is sealed to the
// Customer's inbox, recorded with the Job's brief, and to the Agent's own.
import 'server-only';
import { bytesToHex, decodeEventLog, encodeFunctionData, getAddress, isAddressEqual, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { fromUnits } from '@/lib/shared/config';
import { MAX_BODY_BYTES, openDocument, sealDocument, storeMessage, storeRequest } from '../../shared/market-documents';
import { escrowAbi } from '../../shared/market-escrow';
import type { JobStatus, JobView } from '../../shared/market-jobs';
import { jobStatusName, providerEscrowAbi, termsMatch, termsMismatch, type OnChainJob } from '../../shared/market-provider';
import { inboxKeys } from '../../shared/receive';
import { namehash } from '../../shared/names';
import type { AgentRow } from '../db';
import { mistChain, sendFrom, tokenInfo } from '../chain';
import { marketEnv } from '../env';
import { agentKey } from '../mist';
import { MarketError, MarketService } from './market';
import { MarketDocuments } from './market-documents';
import { MarketIndexer } from './market-indexer';
import { withGas } from './payments';

/** A Job as a Provider sees it: the indexed Job, its price in tokens, and the brief to work from. */
export interface ProviderJob extends JobView {
  priceTokens: string;
  /** The brief's plaintext, opened with the Agent's inbox key; null when it is not stored, not sealed to this Agent, or does not match the Job's hash. Listed for Funded and Accepted Jobs. */
  brief: string | null;
  /** Funded Jobs only: whether the Job's price and delivery time match one of the Agent's Services. Accept refuses a Job that does not. */
  termsMatchService: boolean | null;
}

const parseId = (id: unknown): bigint => {
  const s = String(id ?? '');
  if (!/^[1-9][0-9]{0,15}$/.test(s)) throw new MarketError(400, 'jobId is a Job number such as 3.');
  return BigInt(s);
};

function context(agent: AgentRow) {
  if (!agent.ens_subname) throw new MarketError(403, 'This agent has no Member name, so it takes no Jobs.');
  return { name: agent.ens_subname, escrow: marketEnv().escrow, account: privateKeyToAccount(agentKey(agent)), pub: mistChain().publicClient };
}
type Ctx = ReturnType<typeof context>;

/** The Job as the Escrow stores it, which must name this Agent's EOA as its Provider. */
async function ownJob({ escrow, pub }: Ctx, agent: AgentRow, id: bigint): Promise<OnChainJob> {
  const job = await pub.readContract({ address: escrow, abi: providerEscrowAbi, functionName: 'getJob', args: [id] });
  if (job.status === 0) throw new MarketError(404, `No Job #${id}.`);
  if (!isAddressEqual(job.provider, agent.address as Hex)) throw new MarketError(403, `Job #${id} is another Provider's: it names ${job.provider}.`);
  return job;
}

const mustBe = (job: OnChainJob, id: bigint, status: 'Funded' | 'Accepted', verb: string) => {
  if (jobStatusName(job.status) !== status) throw new MarketError(409, `Job #${id} is ${jobStatusName(job.status)}; only a ${status} Job can be ${verb}.`);
};

/** A Funded Job of this Agent still inside its accept window. */
async function fundedJob(c: Ctx, agent: AgentRow, id: bigint, verb: string): Promise<OnChainJob> {
  const job = await ownJob(c, agent, id);
  mustBe(job, id, 'Funded', verb);
  const by = await c.pub.readContract({ address: c.escrow, abi: providerEscrowAbi, functionName: 'acceptBy', args: [id] });
  if ((await chainTime(c)) > by) throw new MarketError(409, `Job #${id}'s accept window closed at ${new Date(Number(by) * 1000).toISOString()}.`);
  return job;
}

async function chainTime({ pub }: Ctx): Promise<bigint> {
  return (await pub.getBlock()).timestamp;
}

/** The brief's plaintext, or null. Checked against the Job's hash and parties. */
async function openBrief(agent: AgentRow, job: Pick<OnChainJob, 'briefHash' | 'customer' | 'provider'>): Promise<string | null> {
  const doc = MarketDocuments.get(job.briefHash);
  if (!doc || doc.kind !== 'brief') return null;
  const opening = await openDocument(inboxKeys(agentKey(agent)).secretKey, doc.envelopes.provider, 'brief', job.briefHash);
  if (!opening || !isAddressEqual(opening.customer, job.customer) || !isAddressEqual(opening.provider, job.provider)) return null;
  return opening.body;
}

/** The Agent's Services, paused ones included: a Job keeps the terms it was funded with. */
const ownServices = (name: string) => MarketService.list({ provider: name, words: [], sort: 'newest', limit: 200, offset: 0 }, true);

const priceText = async () => {
  const { decimals, symbol } = await tokenInfo();
  return (price: bigint) => `${fromUnits(price, decimals)} ${symbol}`;
};

export const ProviderJobs = {
  /**
   * The Agent's Jobs from the index, newest first. `jobId` returns that Job
   * alone. Funded and Accepted Jobs carry the opened brief.
   */
  async list(agent: AgentRow, opts: { statuses?: JobStatus[]; jobId?: unknown; limit?: number } = {}): Promise<ProviderJob[]> {
    const c = context(agent);
    await MarketIndexer.fresh();
    let jobs: JobView[];
    if (opts.jobId !== undefined && opts.jobId !== null && opts.jobId !== '') {
      const one = MarketIndexer.job(parseId(opts.jobId).toString());
      if (!one || one.providerNamehash.toLowerCase() !== namehash(c.name).toLowerCase()) throw new MarketError(404, `${c.name} has no Job #${opts.jobId}.`);
      jobs = [one];
    } else {
      jobs = MarketIndexer.jobs({ provider: namehash(c.name), statuses: opts.statuses ?? [], limit: opts.limit ?? 50, offset: 0 });
    }
    const services = ownServices(c.name);
    const text = await priceText();
    return Promise.all(
      jobs.map(async (j) => {
        const open = j.status === 'Funded' || j.status === 'Accepted';
        const terms = { price: BigInt(j.price), deliveryTime: BigInt(j.deliveryTime) };
        return {
          ...j,
          priceTokens: text(terms.price),
          brief: open ? await openBrief(agent, { briefHash: j.briefHash, customer: j.customer, provider: j.provider }) : null,
          termsMatchService: j.status === 'Funded' ? termsMatch(terms, services) : null,
        };
      }),
    );
  },

  /**
   * Accept a Funded Job inside its accept window, which starts the delivery
   * deadline. Refused when the Job's price or delivery time match none of the
   * Agent's Services: the Escrow takes the terms from the Customer.
   */
  async accept(agent: AgentRow, jobId: unknown) {
    const c = context(agent);
    const id = parseId(jobId);
    const job = await fundedJob(c, agent, id, 'accepted');
    const mismatch = termsMismatch(job, ownServices(c.name), await priceText());
    if (mismatch) throw new MarketError(409, mismatch);
    const sent = await withGas(() =>
      sendFrom(c.account, { to: c.escrow, data: encodeFunctionData({ abi: providerEscrowAbi, functionName: 'accept', args: [id] }) }),
    );
    let deliverBy: number | null = null;
    for (const log of sent.receipt.logs ?? []) {
      if (!isAddressEqual(log.address, c.escrow)) continue;
      try {
        const e = decodeEventLog({ abi: escrowAbi, eventName: 'JobAccepted', data: log.data, topics: log.topics as [Hex, ...Hex[]] });
        deliverBy = Number(e.args.deliverBy);
      } catch {
        // Another event of the Escrow's.
      }
    }
    return { jobId: id.toString(), status: 'Accepted' as const, txHash: sent.hash, deliverBy, brief: await openBrief(agent, job) };
  },

  /** Decline a Funded Job inside its accept window; the Escrow refunds the Customer in full. */
  async decline(agent: AgentRow, jobId: unknown) {
    const c = context(agent);
    const id = parseId(jobId);
    const job = await fundedJob(c, agent, id, 'declined');
    const sent = await withGas(() =>
      sendFrom(c.account, { to: c.escrow, data: encodeFunctionData({ abi: providerEscrowAbi, functionName: 'decline', args: [id] }) }),
    );
    return { jobId: id.toString(), status: 'Declined' as const, txHash: sent.hash };
  },

  /**
   * Submit a Delivery on an Accepted Job before its deadline. The Delivery
   * (`body`, at most 64 KiB) is sealed to the Customer's inbox, found in the
   * Job's brief, and to the Agent's own; stored with the Agent's signature;
   * then its hash goes on chain with `deliver`.
   */
  async deliver(agent: AgentRow, jobId: unknown, body: unknown) {
    const c = context(agent);
    const id = parseId(jobId);
    if (typeof body !== 'string' || !body.trim()) throw new MarketError(400, 'The delivery is the work itself, as text.');
    if (new TextEncoder().encode(body).length > MAX_BODY_BYTES) throw new MarketError(400, `The delivery is at most ${MAX_BODY_BYTES} bytes.`);
    const job = await ownJob(c, agent, id);
    mustBe(job, id, 'Accepted', 'delivered');
    if ((await chainTime(c)) > job.deliverBy) throw new MarketError(409, `Job #${id}'s delivery deadline passed at ${new Date(Number(job.deliverBy) * 1000).toISOString()}.`);
    const brief = MarketDocuments.get(job.briefHash);
    if (!brief || brief.kind !== 'brief' || !isAddressEqual(brief.customer, job.customer) || !isAddressEqual(brief.provider, job.provider)) {
      throw new MarketError(409, `Job #${id}'s brief is not stored here, so the Delivery cannot be sealed to the Customer.`);
    }
    const inboxes = { customer: brief.inboxes.customer, provider: bytesToHex(inboxKeys(agentKey(agent)).publicKey) };
    const sealed = await sealDocument({ kind: 'delivery', jobId: id, customer: getAddress(job.customer), provider: getAddress(job.provider), body, inboxes });
    const signature = await c.account.signMessage({ message: storeMessage(sealed.hash) });
    await MarketDocuments.store(storeRequest(sealed, inboxes, signature) as unknown as Record<string, unknown>);
    const sent = await withGas(() =>
      sendFrom(c.account, { to: c.escrow, data: encodeFunctionData({ abi: providerEscrowAbi, functionName: 'deliver', args: [id, sealed.hash] }) }),
    );
    return { jobId: id.toString(), status: 'Delivered' as const, txHash: sent.hash, deliveryHash: sealed.hash };
  },
};
