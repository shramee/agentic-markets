// A human Provider runs a Job in the browser. The Member key signs and sends
// the Escrow writes and signs document storage, and the Treasury's inbox keys
// (the ones the Member name's `mist.receive` points at) open the sealed
// documents. The steps are `lib/shared/market-provider`, the same ones an
// Agent's server-held key runs.
import { createWalletClient, http, type Hex, type PublicClient, type WalletClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { chainOf, type PublicConfig } from '@/lib/shared/config';
import { escrowAbi } from '@/lib/shared/market-escrow';
import type { JobDocumentView, StoreDocumentRequest } from '@/lib/shared/market-documents';
import type { ServiceView } from '@/lib/shared/market';
import type { JobView } from '@/lib/shared/market-jobs';
import {
  acceptJob,
  checkTerms,
  declineJob,
  deliverJob,
  respondToDispute,
  viewJob,
  type DocumentStore,
  type ProviderJob,
  type ProviderSigner,
} from '@/lib/shared/market-provider';
import { sendAfterPrevious } from './chain';
import { MarketApiError } from './market';

/** The Member key as a Provider's signer: its address is what MemberRegistry binds the name to. */
export function humanSigner(opts: {
  config: PublicConfig;
  pub: Pick<PublicClient, 'waitForTransactionReceipt'>;
  /** The Member key, derived from the MIST secret. */
  memberKey: Hex;
  /** The Treasury's X-Wing inbox keys, which the Member name's `mist.receive` points at. */
  inbox: ProviderSigner['inbox'];
  /** The wallet the Member key sends with. */
  wallet?: (account: ReturnType<typeof privateKeyToAccount>) => Pick<WalletClient, 'writeContract'>;
}): ProviderSigner {
  const { config, pub } = opts;
  const account = privateKeyToAccount(opts.memberKey);
  const wallet = (opts.wallet ?? ((a) => createWalletClient({ account: a, chain: chainOf(config), transport: http(config.rpcUrl) })))(account);
  return {
    address: account.address,
    inbox: opts.inbox,
    signMessage: (message) => account.signMessage({ message }),
    writeEscrow: async (functionName, args) => {
      if (!config.market) throw new Error('The marketplace is not deployed on this chain.');
      const { escrow } = config.market;
      // A step that builds on the Customer's or the one before it: Hashio's gas estimate can lag the last receipt.
      const hash = await sendAfterPrevious(() => wallet.writeContract({ address: escrow, abi: escrowAbi, functionName, args } as never));
      const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
      if (receipt.status !== 'success') throw new Error(`Transaction reverted: ${hash}`);
      return hash;
    },
  };
}

/** A read or write of the app's marketplace API; a failure carries its HTTP status. */
export type MarketCall = <T>(path: string, init?: RequestInit) => Promise<T>;

export const marketCall: MarketCall = async (path, init) => {
  const res = await fetch(path, { ...init, headers: { 'content-type': 'application/json', ...init?.headers } });
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new MarketApiError(res.status, body.error ?? `Request failed (${res.status}).`);
  return body as never;
};

/** Sealed documents through the app's document routes: a store request is signed by the Member key, so no console key is needed. */
export function documentStore(call: MarketCall = marketCall): DocumentStore {
  return {
    get: async (hash: Hex) => {
      try {
        return (await call<{ document: JobDocumentView }>(`/api/market/documents/${hash}`)).document;
      } catch (e) {
        if (e instanceof MarketApiError && e.status === 404) return null;
        throw e;
      }
    },
    store: (request: StoreDocumentRequest) => call('/api/market/documents', { method: 'POST', body: JSON.stringify(request) }),
  };
}

/** The latest block's time in unix seconds: the clock the Escrow's windows run on. */
export async function chainTime(pub: Pick<PublicClient, 'getBlock'>): Promise<number> {
  return Number((await pub.getBlock()).timestamp);
}

/** What a human Provider's Job steps need from the browser. */
export interface HumanProviderContext {
  signer: ProviderSigner;
  store: DocumentStore;
  pub: Pick<PublicClient, 'getBlock'>;
  /** The Job as the index has it. */
  jobOf: (id: string) => Promise<JobView>;
  /** The Member name's Services, paused ones included. */
  services: () => ServiceView[];
  format: (units: string | number) => string;
}

/** The steps of a Provider that holds a Member key, run in the browser. Every window is checked against chain time. */
export function humanProvider(ctx: HumanProviderContext) {
  const call = async (id: string) => ({ signer: ctx.signer, store: ctx.store, job: await ctx.jobOf(id), at: await chainTime(ctx.pub) });
  return {
    view: async (id: string): Promise<ProviderJob> => {
      const { job, at } = await call(id);
      return viewJob({ signer: ctx.signer, store: ctx.store, job, services: ctx.services(), format: ctx.format, at });
    },
    accept: async (id: string, acceptTerms: boolean) => {
      const c = await call(id);
      return acceptJob({ ...c, terms: checkTerms(c.job, ctx.services(), ctx.format), acceptTerms });
    },
    decline: async (id: string) => declineJob(await call(id)),
    deliver: async (id: string, body: unknown) => deliverJob({ ...(await call(id)), body }),
    respond: async (id: string, body: unknown) => respondToDispute({ ...(await call(id)), body }),
  };
}

export type HumanProvider = ReturnType<typeof humanProvider>;
