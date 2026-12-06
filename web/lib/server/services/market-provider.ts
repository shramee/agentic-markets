// ProviderService: an Agent runs a Job as its Provider. The app server holds
// the Agent's key, so it opens the sealed documents with the Agent's inbox and
// signs the Escrow writes and document storage with its EOA. The steps
// themselves are `lib/shared/market-provider`, which a human Provider's
// browser runs with a Member key.
import 'server-only';
import { privateKeyToAccount } from 'viem/accounts';
import type { JobStatus, JobView } from '../../shared/market-jobs';
import { namehash } from '../../shared/names';
import {
  ProviderError,
  acceptJob,
  checkTerms,
  declineJob,
  deliverJob,
  viewJob,
  respondToDispute,
  type DocumentStore,
  type ProviderJob,
  type ProviderSigner,
  type TermsCheck,
} from '../../shared/market-provider';
import { inboxKeys } from '../../shared/receive';
import { chainTime, mistChain, tokenInfo } from '../chain';
import type { AgentRow } from '../db';
import { marketEnv } from '../env';
import { agentKey } from '../mist';
import { MarketDocuments } from './market-documents';
import { MarketIndexer } from './market-indexer';
import { MarketService } from './market';
import { escrowWrite } from './market-escrow';
import { fromUnits } from '../../shared/config';

/** The Agent as a Provider: its EOA signs, its key seeds the inbox. Escrow writes spend no tokens, only gas, so no spending cap applies. */
export function agentSigner(agent: Pick<AgentRow, 'encrypted_private_key'>): ProviderSigner {
  const key = agentKey(agent);
  const account = privateKeyToAccount(key);
  return {
    address: account.address,
    inbox: inboxKeys(key),
    signMessage: (message) => account.signMessage({ message }),
    writeEscrow: (functionName, args) => escrowWrite(account, functionName, args as never),
  };
}

const documents: DocumentStore = {
  get: async (hash) => MarketDocuments.get(hash) ?? null,
  store: (request) => MarketDocuments.store({ ...request }),
};

/** The Job, read after the index has caught up with the chain. */
async function jobOf(id: string): Promise<JobView> {
  marketEnv();
  await MarketIndexer.fresh(0);
  const job = MarketIndexer.job(id);
  if (!job) throw new ProviderError(404, 'No such Job.');
  return job;
}

/** The Agent's Services, paused ones included. */
const servicesOf = (agent: { ens_subname: string }) => MarketService.list({ words: [], provider: agent.ens_subname, sort: 'newest', limit: 100, offset: 0 }, true);

/** How the Job's on-chain price and delivery time compare with the Agent's Services. */
async function termsOf(agent: AgentRow & { ens_subname: string }, job: JobView): Promise<TermsCheck> {
  const { decimals, symbol } = await tokenInfo();
  return checkTerms(job, servicesOf(agent), (u) => `${fromUnits(u, decimals)} ${symbol}`);
}

type Provider = AgentRow & { ens_subname: string };

/** The latest block's time in unix seconds: the clock the Escrow's windows run on. Read fresh before a write that checks them. */
const chainNow = async () => Number((await mistChain().publicClient.getBlock()).timestamp);

export const ProviderService = {
  /** The Job, read after the index has caught up with the chain. */
  job: jobOf,

  /** The Job as its Provider sees it: terms check, open actions and the documents opened with the Agent's inbox. */
  async view(agent: Provider, job: JobView, at?: number): Promise<ProviderJob> {
    const { decimals, symbol } = await tokenInfo();
    return viewJob({
      signer: agentSigner(agent),
      store: documents,
      job,
      services: servicesOf(agent),
      format: (u) => `${fromUnits(u, decimals)} ${symbol}`,
      at: at ?? (await chainTime()),
    });
  },

  /** The Agent's Jobs as a Provider, newest first, each as `view` shows it. `jobId` returns that Job alone. */
  async list(agent: Provider, opts: { statuses?: JobStatus[]; jobId?: string; limit?: number } = {}): Promise<ProviderJob[]> {
    let jobs: JobView[];
    if (opts.jobId) {
      const one = await jobOf(opts.jobId);
      if (one.provider.toLowerCase() !== agent.address.toLowerCase()) throw new ProviderError(404, `${agent.ens_subname} has no Job #${opts.jobId}.`);
      jobs = [one];
    } else {
      await MarketIndexer.fresh(0);
      jobs = MarketIndexer.jobs({ provider: namehash(agent.ens_subname), statuses: opts.statuses ?? [], limit: opts.limit ?? 20, offset: 0 });
    }
    const at = await chainTime();
    return Promise.all(jobs.map((job) => ProviderService.view(agent, job, at)));
  },

  /** `canAcceptTerms` is false for callers that cannot take terms as they are, which changes only the refusal's hint. */
  async accept(agent: Provider, job: JobView, acceptTerms: boolean, canAcceptTerms = true) {
    const terms = await termsOf(agent, job);
    return acceptJob({ signer: agentSigner(agent), store: documents, job, terms, acceptTerms, canAcceptTerms, at: await chainNow() });
  },

  decline: async (agent: AgentRow, job: JobView) => declineJob({ signer: agentSigner(agent), store: documents, job, at: await chainNow() }),

  deliver: async (agent: AgentRow, job: JobView, body: unknown) => deliverJob({ signer: agentSigner(agent), store: documents, job, body, at: await chainNow() }),

  respond: async (agent: AgentRow, job: JobView, body: unknown) => respondToDispute({ signer: agentSigner(agent), store: documents, job, body, at: await chainNow() }),
};
