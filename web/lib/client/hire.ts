// A Customer hires a Service from their Treasury without linking the two. The
// Job gets a one-time Customer key derived from the MIST secret. The brief is
// sealed to that key's inbox and the Provider's, and stored before its hash
// goes on chain. One relayed Treasury withdrawal pays the key the price plus
// gas, bought on Uniswap by the RelayRouter. The key then approves the Escrow
// and funds the Job.
import { bytesToHex, createWalletClient, erc20Abi, http, isAddressEqual, zeroAddress, type Address, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { chainOf, type PublicConfig } from '@/lib/shared/config';
import { fundingNeeded } from '@/lib/shared/customer-key';
import { sendAfterPrevious } from './chain';
import { firstUnspentKey, type SpentStore } from './customer-keys';
import { escrowAbi, fundedJob, jobTerms, registryAbi, type FundedJob } from '@/lib/shared/market-escrow';
import { sealAndStoreDocument, type Party, type StoreDocumentRequest } from '@/lib/shared/market-documents';
import type { ServiceView } from '@/lib/shared/market';
import { namehash } from '@/lib/shared/names';
import { inboxKeys, type MistReceive } from '@/lib/shared/receive';
import type { RelayQuote } from '@/lib/shared/relay';
import type { MistTreasuryService } from './treasury';

type Market = NonNullable<PublicConfig['market']>;

/** A one-time Customer key that has not funded a Job yet, with what it already holds. */
export interface CustomerKey {
  index: number;
  account: PrivateKeyAccount;
  /** Seeds the key's X-Wing inbox. */
  privateKey: Hex;
  nonce: number;
  usdc: bigint;
  native: bigint;
}

/**
 * The first of the Customer's keys that has not funded a Job. Keys are
 * derived in order, so every earlier key is spent (`store` remembers how many,
 * so only the keys after them are checked). A key part way through a
 * hire (funded, or approved but not funded) is returned with its balances, so
 * the next hire picks up from there.
 */
export async function nextCustomerKey(keyOf: (index: number) => Hex, pub: PublicClient, token: Address, store?: SpentStore): Promise<CustomerKey> {
  const { index, nonce } = await firstUnspentKey(keyOf, pub, store);
  const privateKey = keyOf(index);
  const account = privateKeyToAccount(privateKey);
  const [usdc, native] = await Promise.all([
    pub.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] }),
    pub.getBalance({ address: account.address }),
  ]);
  return { index, account, privateKey, nonce, usdc, native };
}

/** Who the brief is sealed to on the Provider's side. */
export interface ProviderParty {
  /** The acting address MemberRegistry binds the Provider's Member name to: the Job's Provider. */
  address: Address;
  /** The X-Wing inbox key in the Member name's `mist.receive` record. */
  inbox: Hex;
}

/** The Provider's bound acting address and inbox, or an error naming what is missing. */
export async function providerParty(
  market: Market,
  pub: PublicClient,
  provider: string,
  resolve: (name: string) => Promise<{ mistReceive: MistReceive | null }>,
): Promise<ProviderParty> {
  const [address, resolved] = await Promise.all([
    pub.readContract({ address: market.registry, abi: registryAbi, functionName: 'addressOf', args: [namehash(provider)] }),
    resolve(provider),
  ]);
  if (isAddressEqual(address, zeroAddress)) throw new Error(`${provider} is not bound on the MemberRegistry yet, so it cannot take Jobs.`);
  if (!resolved.mistReceive) throw new Error(`${provider} has no mist.receive record to seal the brief to.`);
  return { address, inbox: resolved.mistReceive.inbox };
}

export const HIRE_STAGES = { seal: 'Sealing the brief', approve: 'Approving the Escrow', fund: 'Funding the Job' } as const;

export interface Hired {
  job: FundedJob;
  briefHash: Hex;
  withdrawTx: Hex | null;
  approveTx: Hex | null;
  fundTx: Hex;
}

/**
 * Hire `service`: seal and store the brief, withdraw the price and gas to the
 * Customer key (when `quote` is given), approve the Escrow and fund the Job.
 */
export async function hire(opts: {
  config: PublicConfig;
  pub: PublicClient;
  treasury: MistTreasuryService;
  service: ServiceView;
  brief: string;
  key: CustomerKey;
  provider: ProviderParty;
  /** The relay terms for the withdrawal to the key; null when the key already holds the price and gas. */
  quote: RelayQuote | null;
  /** Stores a sealed document through `POST /api/market/documents`. */
  store: (request: StoreDocumentRequest) => Promise<unknown>;
  step: (stage: string) => void;
}): Promise<Hired> {
  const { config, pub, treasury, service, key, provider, quote, step } = opts;
  const market = config.market;
  if (!market) throw new Error('The marketplace is not deployed on this chain.');
  const terms = jobTerms(service);
  const customer = key.account.address;

  step(HIRE_STAGES.seal);
  const inboxes: Record<Party, Hex> = { customer: bytesToHex(inboxKeys(key.privateKey).publicKey), provider: provider.inbox };
  const sealed = await sealAndStoreDocument({
    kind: 'brief',
    jobId: 0n,
    customer,
    provider: provider.address,
    body: opts.brief,
    inboxes,
    signMessage: (message) => key.account.signMessage({ message }),
    store: opts.store,
  });

  const need = fundingNeeded(service.price, key, config.customerGas);
  let withdrawTx: Hex | null = null;
  if (need.withdraw) {
    if (!quote) throw new Error('Quote the relay before proving.');
    withdrawTx = await treasury.withdraw(customer, need.amount, quote);
  }

  const wallet = createWalletClient({ account: key.account, chain: chainOf(config), transport: http(config.rpcUrl) });
  const mined = async (sent: Promise<Hex>) => {
    const hash = await sent;
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (r.status !== 'success') throw new Error(`Transaction reverted: ${hash}`);
    return r;
  };

  step(HIRE_STAGES.approve);
  let approveTx: Hex | null = null;
  const allowance = await pub.readContract({ address: config.book.token, abi: erc20Abi, functionName: 'allowance', args: [customer, market.escrow] });
  if (allowance < terms.price) {
    const approved = await mined(sendAfterPrevious(() => wallet.writeContract({ address: config.book.token, abi: erc20Abi, functionName: 'approve', args: [market.escrow, terms.price] })));
    approveTx = approved.transactionHash;
  }

  step(HIRE_STAGES.fund);
  const funded = await mined(
    sendAfterPrevious(() =>
      wallet.writeContract({ address: market.escrow, abi: escrowAbi, functionName: 'fund', args: [terms.providerName, terms.price, terms.deliveryTime, sealed.hash] }),
    ),
  );
  const job = fundedJob(market.escrow, funded.logs);
  if (!job) throw new Error(`The Job was funded, but its JobFunded event was not found: ${funded.transactionHash}`);
  return { job, briefHash: sealed.hash, withdrawTx, approveTx, fundTx: funded.transactionHash };
}
