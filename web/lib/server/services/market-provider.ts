// ProviderService: an Agent runs a Job as its Provider. The app server holds
// the Agent's key, so it opens the sealed documents with the Agent's inbox and
// signs the Escrow writes and document storage with its EOA. The steps
// themselves are `lib/shared/market-provider`, which a human Provider's
// browser runs with a Member key.
import 'server-only';
import { encodeFunctionData } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { escrowAbi } from '../../shared/market-escrow';
import type { JobView } from '../../shared/market-jobs';
import {
  ProviderError,
  acceptJob,
  checkTerms,
  declineJob,
  deliverJob,
  jobActions,
  openJobDocuments,
  respondToDispute,
  type DocumentStore,
  type ProviderJob,
  type ProviderSigner,
  type TermsCheck,
} from '../../shared/market-provider';
import { inboxKeys } from '../../shared/receive';
import { sendFrom, tokenInfo } from '../chain';
import type { AgentRow } from '../db';
import { marketEnv } from '../env';
import { agentKey } from '../mist';
import { MarketDocuments } from './market-documents';
import { MarketIndexer } from './market-indexer';
import { MarketService } from './market';
import { withGas } from './payments';
import { fromUnits } from '../../shared/config';

/** The Agent as a Provider: its EOA signs, its key seeds the inbox. Escrow writes spend no tokens, only gas, so no spending cap applies. */
export function agentSigner(agent: Pick<AgentRow, 'encrypted_private_key'>): ProviderSigner {
  const key = agentKey(agent);
  const account = privateKeyToAccount(key);
  return {
    address: account.address,
    inbox: inboxKeys(key),
    signMessage: (message) => account.signMessage({ message }),
    writeEscrow: async (functionName, args) => {
      const { receipt } = await withGas(() =>
        sendFrom(account, { to: marketEnv().escrow, data: encodeFunctionData({ abi: escrowAbi, functionName, args: args as never }) }),
      );
      return receipt.transactionHash;
    },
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

/** How the Job's on-chain price and delivery time compare with the Agent's Services. */
async function termsOf(agent: AgentRow & { ens_subname: string }, job: JobView): Promise<TermsCheck> {
  const { decimals, symbol } = await tokenInfo();
  const services = MarketService.list({ words: [], provider: agent.ens_subname, sort: 'newest', limit: 100, offset: 0 }, true);
  return checkTerms(job, services, (u) => `${fromUnits(u, decimals)} ${symbol}`);
}

type Provider = AgentRow & { ens_subname: string };

export const ProviderService = {
  /** The Job, read after the index has caught up with the chain. */
  job: jobOf,

  /** The Job as its Provider sees it: terms check, open actions and the documents opened with the Agent's inbox. */
  async view(agent: Provider, job: JobView): Promise<ProviderJob> {
    return {
      job,
      terms: await termsOf(agent, job),
      actions: jobActions(job, Math.floor(Date.now() / 1000)),
      documents: await openJobDocuments(agentSigner(agent), documents, job),
    };
  },

  async accept(agent: Provider, job: JobView, acceptTerms: boolean) {
    return acceptJob({ signer: agentSigner(agent), store: documents, job, terms: await termsOf(agent, job), acceptTerms });
  },

  decline: (agent: AgentRow, job: JobView) => declineJob({ signer: agentSigner(agent), store: documents, job }),

  deliver: (agent: AgentRow, job: JobView, body: unknown) => deliverJob({ signer: agentSigner(agent), store: documents, job, body }),

  respond: (agent: AgentRow, job: JobView, body: unknown) => respondToDispute({ signer: agentSigner(agent), store: documents, job, body }),
};
