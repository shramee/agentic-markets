// The marketplace half of `npm run e2e`: the Job lifecycle on the deployed
// MarketEscrow, through the running app. A human Provider holds a Member name
// (claimed on its first run) and a Service, and its name is bound on the
// MemberRegistry. A Customer
// hires it from their Treasury three times, each Job on its own one-time key
// funded by one relayed withdrawal, and takes each Job down one path:
//
//   A. accept, Delivery, Revision, second Delivery, accept (release with the
//      Platform Fee), Review
//   B. decline (full refund), refund shielded back into the Treasury
//   C. accept, Delivery, Dispute, response, reveals, a 2-of-3 Committee
//      Ruling with a split, the Customer's share shielded back
//
// After each path the Provider's Reputation is checked on chain and through
// the API. The Customer acts through the console's Jobs code
// (`lib/client/jobs.ts`); the Provider signs its Job steps with its Member
// key, and the Committee signs with `scripts/committee/committee.mjs`.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { bytesToHex, decodeEventLog, encodeFunctionData, erc20Abi, isAddressEqual, type Address, type Hex, type PublicClient, type TransactionReceipt } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { ownerOf, type SentTx } from '@mistcash/sdk';
import { hire, nextCustomerKey, providerParty, type CustomerKey } from '@/lib/client/hire';
import { acceptDelivery, customerJobs, openDispute, readJobDocuments, requestRevision, review, type ActionContext, type CustomerJob } from '@/lib/client/jobs';
import { consoleKey, memberKey } from '@/lib/client/identity';
import { shieldKeys, spentKeysHolding } from '@/lib/client/shield';
import { ME, type MistTreasuryService } from '@/lib/client/treasury';
import { txUrl, type PublicConfig } from '@/lib/shared/config';
import { customerKey, fundingNeeded } from '@/lib/shared/customer-key';
import { prepareRuling, verifyReveal, type DisputeCase } from '@/lib/shared/market-committee';
import { openDocument, sealAndStoreDocument, type DocumentKind, type DocumentOpening, type JobDocumentView } from '@/lib/shared/market-documents';
import { escrowAbi, registryAbi } from '@/lib/shared/market-escrow';
import type { ServiceView } from '@/lib/shared/market';
import type { JobStatus, JobView, ReputationView } from '@/lib/shared/market-jobs';
import { consoleOwnerId, memberClaimMessage } from '@/lib/shared/member-claim';
import { namehash } from '@/lib/shared/names';
import { inboxKeys, type MistReceive } from '@/lib/shared/receive';
import type { RelayQuote } from '@/lib/shared/relay';

/** What the MIST half of the e2e hands over. */
export interface MarketRun {
  app: string;
  pub: PublicClient;
  config: PublicConfig & { market: NonNullable<PublicConfig['market']> };
  /** The prover's hash, which gives the Provider's MIST note owner. */
  hash2: Parameters<typeof ownerOf>[1]['hash2'];
  /** Sends one transaction from `account` and returns its successful receipt. */
  send: (account: PrivateKeyAccount, tx: { to: Hex; data: Hex }) => Promise<SentTx>;
  /** The relay terms for a withdrawal to `recipient`, refused when the fee is too high. */
  quote: (recipient: Hex, gas: string) => Promise<RelayQuote>;
  assert: (ok: boolean, msg: string) => void;
  /** The Customer's Treasury and the MIST secret its one-time keys come from. */
  customer: { treasury: MistTreasuryService; secret: string };
  /** The Provider's MIST secret: its Member key (which already holds gas), console key and inbox come from it. */
  provider: { secret: string; label: string };
}

/** Token base units of the e2e Service's price. 25% of it, and 40% of it, are whole base units. */
export const PRICE = 4_000_000n;
const RULING_BPS = 4_000;
const REVIEW = { score: 5, note: 'Clear Delivery, quick Revision.' };

/** A party to a Job: its acting key and the X-Wing inbox its envelope opens with. */
interface Party {
  account: PrivateKeyAccount;
  inbox: Hex;
  inboxSecret: Uint8Array;
}

interface Provider extends Party {
  name: string;
  consoleKey: string;
  service: ServiceView;
}

interface Hired {
  id: bigint;
  key: CustomerKey;
  customer: Party;
  /** The Job's Customer and Provider addresses, which every document names. */
  parties: { jobId: bigint; customer: Address; provider: Address };
}

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const COMMITTEE_SCRIPT = `${repoRoot}scripts/committee/committee.mjs`;
const COMMITTEE_KEYS = `${repoRoot}.dev/committee-keys.json`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Hashio can answer a read from a node a block or two behind a receipt it
 * just returned. Re-reads until `ok` holds, for up to 30 seconds, and returns
 * the last value read.
 */
export async function settled<T>(read: () => Promise<T>, ok: (value: T) => boolean): Promise<T> {
  for (let i = 0; ; i++) {
    const value = await read();
    if (ok(value) || i >= 15) return value;
    await sleep(2_000);
  }
}

export async function runMarket(run: MarketRun): Promise<void> {
  const { app, pub, config, send, assert } = run;
  const market = config.market;
  const token = config.book.token;
  const link = (hash: Hex) => txUrl(config, hash) ?? hash;
  const fmt = (u: bigint) => (Number(u) / 1e6).toFixed(6);

  async function api<T>(path: string, init: { method?: string; body?: unknown; consoleKey?: string } = {}): Promise<T> {
    const res = await fetch(`${app}${path}`, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(init.consoleKey ? { 'x-console-key': init.consoleKey } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${path}: ${res.status} ${json.error ?? ''}`);
    return json as T;
  }

  const balance = (a: Address) => pub.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [a] });
  /** The balance once it reads `want`, or the last value read. */
  const balanceIs = (a: Address, want: bigint) => settled(() => balance(a), (b) => b === want);

  /** The Escrow's events in a receipt, by name. */
  function events(receipt: Pick<TransactionReceipt, 'logs'>, eventName: string) {
    return receipt.logs.flatMap((log) => {
      if (!isAddressEqual(log.address, market.escrow)) return [];
      try {
        const e = decodeEventLog({ abi: escrowAbi, data: log.data, topics: log.topics });
        return e.eventName === eventName ? [e.args as Record<string, unknown>] : [];
      } catch {
        return [];
      }
    });
  }

  /** TestUSDC transfers in a receipt, as `to → amount`. */
  function transfers(receipt: Pick<TransactionReceipt, 'logs'>) {
    return receipt.logs.flatMap((log) => {
      if (!isAddressEqual(log.address, token)) return [];
      try {
        const e = decodeEventLog({ abi: erc20Abi, eventName: 'Transfer', data: log.data, topics: log.topics });
        return [{ to: e.args.to, value: e.args.value }];
      } catch {
        return [];
      }
    });
  }

  /** One Escrow call from `account`; returns the receipt after printing its link. */
  async function escrow(account: PrivateKeyAccount, label: string, data: Hex): Promise<TransactionReceipt> {
    const hash = (await send(account, { to: market.escrow, data })).receipt.transactionHash as Hex;
    console.log(`   ${label}: ${link(hash)}`);
    return (await pub.getTransactionReceipt({ hash })) as TransactionReceipt;
  }

  /** The Job as the app's index has it, once it reaches `status`. */
  async function jobIn(id: bigint, status: JobStatus): Promise<JobView> {
    let last = '';
    for (let i = 0; i < 40; i++) {
      const { job } = await api<{ job: JobView }>(`/api/market/jobs/${id}`).catch((e: Error) => ((last = e.message), { job: null as unknown as JobView }));
      if (job?.status === status) return job;
      if (job) last = job.status;
      await sleep(3_000);
    }
    throw new Error(`FAIL: Job #${id} did not reach ${status} in the app's index (last: ${last})`);
  }

  type Counters = Omit<ReputationView, 'averageScore'>;
  const counters = (r: Counters): Counters => ({ jobsCompleted: Number(r.jobsCompleted), reviewCount: Number(r.reviewCount), scoreSum: Number(r.scoreSum), disputesLost: Number(r.disputesLost) });
  const onChain = async (name: string) =>
    counters((await pub.readContract({ address: market.escrow, abi: escrowAbi, functionName: 'reputationOf', args: [namehash(name)] })) as unknown as Counters);
  const text = (r: Counters) => `${r.jobsCompleted} completed, ${r.reviewCount} reviews scoring ${r.scoreSum}, ${r.disputesLost} Disputes lost`;

  /** The Provider's Reputation on chain and through the API, which must both be `start` plus `delta`. */
  async function reputationIs(name: string, start: Counters, delta: Partial<Counters>, after: string) {
    const want = counters({
      jobsCompleted: start.jobsCompleted + (delta.jobsCompleted ?? 0),
      reviewCount: start.reviewCount + (delta.reviewCount ?? 0),
      scoreSum: start.scoreSum + (delta.scoreSum ?? 0),
      disputesLost: start.disputesLost + (delta.disputesLost ?? 0),
    });
    const chain = await settled(() => onChain(name), (c) => JSON.stringify(c) === JSON.stringify(want));
    const viaApi = counters((await api<{ reputation: ReputationView }>(`/api/market/providers/${encodeURIComponent(name)}`)).reputation);
    assert(JSON.stringify(chain) === JSON.stringify(want), `Reputation after ${after} on chain: ${text(chain)}`);
    assert(JSON.stringify(viaApi) === JSON.stringify(want), `Reputation after ${after} through the API: ${text(viaApi)}`);
  }

  /** Seals a document to both parties, stores it signed by its author, and returns its hash and opening. */
  async function seal(kind: DocumentKind, hired: Hired, author: Party, provider: Party, body: string) {
    const inboxes = { customer: hired.customer.inbox, provider: provider.inbox };
    const sealed = await sealAndStoreDocument({
      kind,
      jobId: hired.id,
      customer: hired.parties.customer,
      provider: hired.parties.provider,
      body,
      inboxes,
      signMessage: (message) => author.account.signMessage({ message }),
      store: (request) => api('/api/market/documents', { body: request }),
    });
    return { hash: sealed.hash, opening: sealed.opening };
  }

  /** Fetches a stored document and opens the reader's envelope against the hash the Job records. */
  async function read(hash: Hex, kind: DocumentKind, reader: Party, side: 'customer' | 'provider', body: string): Promise<DocumentOpening> {
    const { document } = await api<{ document: JobDocumentView }>(`/api/market/documents/${hash}`);
    const opening = await openDocument(reader.inboxSecret, document.envelopes[side], kind, hash);
    assert(opening?.body === body, `the ${side} opens the ${kind} and it matches the hash on chain`);
    return opening!;
  }

  // ── Provider: Member name, Service, binding ─────────────────────────────
  console.log('\nProvider holds a Member name and lists a Service');
  const provider: Provider = await (async () => {
    const { secret, label } = run.provider;
    const account = privateKeyToAccount(memberKey(secret));
    const keys = inboxKeys(secret);
    const inbox = bytesToHex(keys.publicKey);
    const ck = consoleKey(secret);
    let { name } = await api<{ name: string | null }>('/api/ens/claim', { consoleKey: ck });
    if (!name) {
      const owner = await ownerOf(ME, { secret, hash2: run.hash2 });
      const message = memberClaimMessage({ label, chainId: config.chainId, owner, inbox, consoleOwner: consoleOwnerId(ck) });
      const signature = await account.signMessage({ message });
      ({ name } = await api<{ name: string }>('/api/ens/claim', { consoleKey: ck, body: { label, member: account.address, owner, inbox, signature } }));
      console.log(`   claimed ${name}`);
    }
    if (!name) throw new Error('FAIL: the Member name claim returned no name');
    const resolved = await api<{ address: Hex | null; mistReceive: MistReceive | null }>(`/api/ens/resolve/${encodeURIComponent(name)}`);
    assert(!!resolved.address && isAddressEqual(resolved.address, account.address), `${name} resolves to the Member key ${account.address}`);
    assert(resolved.mistReceive?.inbox.toLowerCase() === inbox.toLowerCase(), `${name}'s mist.receive carries the Provider's inbox`);
    const terms = {
      title: 'E2E research memo',
      description: 'A one-page research memo, written for the marketplace end-to-end run.',
      price: Number(PRICE),
      deliveryHours: 24,
      briefInstructions: 'Name the topic and the questions to answer.',
      tags: ['research', 'writing'],
    };
    const mine = await api<{ services: ServiceView[] }>('/api/market/services/mine', { consoleKey: ck });
    let service = mine.services.find((s) => s.title === terms.title && !s.paused && s.price === terms.price && s.deliveryHours === terms.deliveryHours);
    if (!service) {
      const listed = await api<{ service: ServiceView; bindTx: Hex | null }>('/api/market/services', { consoleKey: ck, body: terms });
      service = listed.service;
      console.log(`   listed Service ${service.id}${listed.bindTx ? `, bound: ${link(listed.bindTx)}` : ''}`);
    }
    const binding = await api<{ txHash: Hex | null }>('/api/market/members/bind', { consoleKey: ck, body: { name, address: account.address } });
    const boundTo = await pub.readContract({ address: market.registry, abi: registryAbi, functionName: 'addressOf', args: [namehash(name)] });
    assert(isAddressEqual(boundTo, account.address), `MemberRegistry binds ${name} to the Member key${binding.txHash ? `: ${link(binding.txHash)}` : ''}`);
    const { services } = await api<{ services: ServiceView[] }>(`/api/market/services?provider=${encodeURIComponent(name)}`);
    assert(services.some((s) => s.id === service.id), `the Service "${service.title}" is public`);
    return { name, account, inbox, inboxSecret: keys.secretKey, consoleKey: ck, service };
  })();
  // The app answers Job and Provider routes once its index has caught up with the Escrow.
  for (let i = 0; ; i++) {
    const res = await fetch(`${app}/api/market/jobs?limit=1`);
    if (res.ok) break;
    if (res.status !== 503 || i === 100) throw new Error(`FAIL: the app's Job index: ${res.status} ${(await res.json().catch(() => ({}))).error ?? ''}`);
    if (i === 0) console.log('   waiting for the app to index the Escrow');
    await sleep(5_000);
  }
  const start = await onChain(provider.name);
  await reputationIs(provider.name, start, {}, 'listing');

  // ── Customer: hire from the Treasury ────────────────────────────────────
  const keyOf = (index: number) => customerKey(run.customer.secret, index);
  const resolve = (name: string) => api<{ mistReceive: MistReceive | null }>(`/api/ens/resolve/${encodeURIComponent(name)}`);

  async function hireJob(brief: string): Promise<Hired> {
    const { treasury } = run.customer;
    const key = await nextCustomerKey(keyOf, pub, token);
    const party = await providerParty(market, pub, provider.service.provider, resolve);
    const need = fundingNeeded(provider.service.price, key, config.customerGas);
    const quote = need.withdraw ? await run.quote(key.account.address, need.gas) : null;
    const shieldedBefore = treasury.getShieldedBalance();
    const hired = await hire({
      config,
      pub,
      treasury,
      service: provider.service,
      brief,
      key,
      provider: party,
      quote,
      store: (request) => api('/api/market/documents', { body: request }),
      step: (s) => console.log(`   · ${s}`),
    });
    const id = hired.job.jobId;
    console.log(`   withdrawal: ${hired.withdrawTx ? link(hired.withdrawTx) : 'none'}\n   approve: ${hired.approveTx ? link(hired.approveTx) : 'none'}\n   fund: ${link(hired.fundTx)}`);
    assert(
      treasury.getShieldedBalance() === shieldedBefore - need.amount - (quote ? BigInt(quote.terms.swapToFeeAmount) : 0n),
      `the Treasury paid ${fmt(need.amount)} and the relay fee to Customer key #${key.index}`,
    );
    assert(
      isAddressEqual(hired.job.provider, provider.account.address) && isAddressEqual(hired.job.customer, key.account.address) && hired.job.price === PRICE,
      `Job #${id} funded by Customer key #${key.index} for ${fmt(PRICE)}, Provider ${provider.name}`,
    );
    assert((await balanceIs(key.account.address, 0n)) === 0n, 'the Customer key holds no TestUSDC after funding');
    const job = await jobIn(id, 'Funded');
    assert(job.briefHash.toLowerCase() === hired.briefHash.toLowerCase() && job.providerName === provider.name, `the app indexes Job #${id} with its brief and Provider name`);
    const customer: Party = { account: key.account, inbox: bytesToHex(inboxKeys(key.privateKey).publicKey), inboxSecret: inboxKeys(key.privateKey).secretKey };
    return { id, key, customer, parties: { jobId: id, customer: key.account.address, provider: provider.account.address } };
  }

  /** The Provider opens the brief and checks the Job's terms against its Service before accepting. */
  async function providerAccepts(hired: Hired, brief: string) {
    const job = await jobIn(hired.id, 'Funded');
    await read(job.briefHash, 'brief', provider, 'provider', brief);
    assert(BigInt(job.price) === BigInt(provider.service.price) && job.deliveryTime === provider.service.deliveryHours * 3600, `Job #${hired.id}'s terms match the Service`);
    const r = await escrow(provider.account, 'accept', encodeFunctionData({ abi: escrowAbi, functionName: 'accept', args: [hired.id] }));
    assert(events(r, 'JobAccepted').length === 1, `the Provider accepts Job #${hired.id}`);
    await jobIn(hired.id, 'Accepted');
  }

  async function deliver(hired: Hired, body: string) {
    const doc = await seal('delivery', hired, provider, provider, body);
    const r = await escrow(provider.account, 'deliver', encodeFunctionData({ abi: escrowAbi, functionName: 'deliver', args: [hired.id, doc.hash] }));
    assert(events(r, 'JobDelivered')[0]?.deliveryHash === doc.hash, `the Provider delivers Job #${hired.id}`);
    const docs = await readJobDocuments(apiGet, await customerJob(hired, 'Delivered'));
    assert(docs.bodies.delivery === body, `the Customer opens the Delivery and it matches the hash on chain`);
    return doc;
  }

  /** Shields every spent Customer key's TestUSDC into the Treasury and checks it arrived. */
  async function shieldBack(expect: { key: CustomerKey; amount: bigint }) {
    const { treasury } = run.customer;
    const held = await settled(() => spentKeysHolding(keyOf, pub, token), (h) => h.some((k) => k.index === expect.key.index && k.usdc === expect.amount));
    const mine = held.find((k) => k.index === expect.key.index);
    assert(mine?.usdc === expect.amount, `Customer key #${expect.key.index} holds ${fmt(expect.amount)} to shield`);
    const before = treasury.getShieldedBalance();
    const done = await shieldKeys({ config, pub, treasury, keys: held, step: (s) => console.log(`   · ${s}`) });
    for (const d of done) {
      assert(!!d.depositTx, `Customer key #${d.index} deposited ${fmt(d.amount)} into MIST${d.depositTx ? `: ${link(d.depositTx)}` : `: ${d.error}`}`);
    }
    const total = done.reduce((s, d) => s + d.amount, 0n);
    assert(treasury.getShieldedBalance() === before + total, `the Treasury's shielded balance grew by ${fmt(total)}`);
    assert((await balanceIs(expect.key.account.address, 0n)) === 0n, `Customer key #${expect.key.index} holds no TestUSDC`);
  }

  const feeAddress = await pub.readContract({ address: market.escrow, abi: escrowAbi, functionName: 'feeAddress' });

  // The Customer's side, as the console's Jobs panel runs it.
  const apiGet = <T,>(path: string) => api<T>(path);
  const actions: ActionContext = { config, pub, store: (request) => api('/api/market/documents', { body: request }), step: (s) => console.log(`   · ${s}`) };
  /** The Job as the Customer's Jobs list has it, once the index shows `status`. */
  async function customerJob(hired: Hired, status: JobStatus): Promise<CustomerJob> {
    await jobIn(hired.id, status);
    const { jobs } = await customerJobs(config, pub, keyOf, apiGet);
    const job = jobs.find((j) => j.id === hired.id);
    assert(job?.job.status === status && job.key.index === hired.key.index, `the Customer's Jobs list shows Job #${hired.id} ${status} on key #${hired.key.index}`);
    return job!;
  }
  /** A Customer action's receipt, after printing its link. */
  async function customerTx(label: string, sent: Promise<Hex>): Promise<TransactionReceipt> {
    const hash = await sent;
    console.log(`   ${label}: ${link(hash)}`);
    return (await pub.getTransactionReceipt({ hash })) as TransactionReceipt;
  }

  // ── A. Delivery, Revision, release, Review ──────────────────────────────
  console.log('\nJob A: hire, accept, Delivery, Revision, second Delivery, release, Review');
  const briefA = 'Compare three privacy-preserving payment designs in one page.';
  const a = await hireJob(briefA);
  await providerAccepts(a, briefA);
  await deliver(a, 'Memo v1: the three designs, compared.');
  const jobA = await customerJob(a, 'Delivered');
  const docsA = await readJobDocuments(apiGet, jobA);
  let r = await customerTx('requestRevision', requestRevision(actions, jobA, 'Add a table of the trade-offs.', docsA.providerInbox));
  const revisionHash = events(r, 'RevisionRequested')[0]?.revisionHash as Hex;
  assert(!!revisionHash, `the Customer asks for Job #${a.id}'s one Revision`);
  const revised = await jobIn(a.id, 'Accepted');
  assert(revised.revised && revised.revisionHash?.toLowerCase() === revisionHash.toLowerCase(), 'the app records the Revision');
  await read(revisionHash, 'revision', provider, 'provider', 'Add a table of the trade-offs.');
  await deliver(a, 'Memo v2: the designs, compared, with a trade-off table.');
  const providerBefore = await balance(provider.account.address);
  r = await customerTx('acceptDelivery', acceptDelivery(actions, await customerJob(a, 'Delivered')));
  const released = events(r, 'JobReleased')[0];
  const fee = PRICE / 4n;
  assert(released?.amount === PRICE - fee && released?.fee === fee, `release pays the Provider ${fmt(PRICE - fee)} and a ${fmt(fee)} Platform Fee`);
  assert(transfers(r).some((t) => isAddressEqual(t.to, feeAddress) && t.value === fee), `the Platform Fee went to the fee address ${feeAddress}`);
  assert((await balanceIs(provider.account.address, providerBefore + PRICE - fee)) === providerBefore + PRICE - fee, "the Provider's Member key received its 75%");
  await jobIn(a.id, 'Released');
  await reputationIs(provider.name, start, { jobsCompleted: 1 }, 'the release');
  r = await customerTx('review', review(actions, await customerJob(a, 'Released'), REVIEW.score, REVIEW.note));
  assert(events(r, 'JobReviewed')[0]?.score === REVIEW.score, `the Customer reviews Job #${a.id}: ${REVIEW.score}/5`);
  await reputationIs(provider.name, start, { jobsCompleted: 1, reviewCount: 1, scoreSum: REVIEW.score }, 'the Review');
  const { reviews } = await api<{ reviews: { jobId: string; score: number; note: string; author: string }[] }>(`/api/market/providers/${encodeURIComponent(provider.name)}`);
  assert(reviews.some((v) => v.jobId === String(a.id) && v.note === REVIEW.note && v.author === `the Customer of Job #${a.id}`), 'the Review is public, by "the Customer of Job #n"');

  // ── B. Decline, refund, shield ──────────────────────────────────────────
  console.log('\nJob B: hire, decline, refund shielded back into the Treasury');
  const b = await hireJob('Translate a two-page brief into Spanish.');
  r = await escrow(provider.account, 'decline', encodeFunctionData({ abi: escrowAbi, functionName: 'decline', args: [b.id] }));
  const refund = events(r, 'JobRefunded')[0];
  assert(events(r, 'JobDeclined').length === 1 && refund?.amount === PRICE && isAddressEqual(refund.customer as Address, b.key.account.address), `the Provider declines Job #${b.id}; the Customer key is refunded ${fmt(PRICE)}`);
  await jobIn(b.id, 'Declined');
  await shieldBack({ key: b.key, amount: PRICE });
  await reputationIs(provider.name, start, { jobsCompleted: 1, reviewCount: 1, scoreSum: REVIEW.score }, 'the refund');

  // ── C. Dispute, response, Ruling with a split ───────────────────────────
  console.log('\nJob C: hire, accept, Delivery, Dispute, response, reveals, 2-of-3 Ruling, Customer share shielded back');
  const briefC = 'Summarise the last month of Hedera governance votes.';
  const c = await hireJob(briefC);
  await providerAccepts(c, briefC);
  const deliveryC = await deliver(c, 'Summary: two of the votes.');
  const statementBody = 'The summary covers two of the five votes.';
  const jobCDelivered = await customerJob(c, 'Delivered');
  const docsC = await readJobDocuments(apiGet, jobCDelivered);
  r = await customerTx('dispute', openDispute(actions, jobCDelivered, statementBody, docsC.providerInbox));
  const disputeHash = events(r, 'JobDisputed')[0]?.disputeHash as Hex;
  assert(!!disputeHash, `the Customer disputes Job #${c.id}`);
  await jobIn(c.id, 'Disputed');
  await read(disputeHash, 'dispute', provider, 'provider', statementBody);
  const statement = { hash: disputeHash, opening: await read(disputeHash, 'dispute', c.customer, 'customer', statementBody) };
  const response = await seal('response', c, provider, provider, 'The other three votes were cancelled; the summary says so.');
  r = await escrow(provider.account, 'respond', encodeFunctionData({ abi: escrowAbi, functionName: 'respond', args: [c.id, response.hash] }));
  assert(events(r, 'DisputeResponded')[0]?.responseHash === response.hash, `the Provider responds to the Dispute on Job #${c.id}`);

  // Each party reveals what it holds; the Committee checks every opening against the Job.
  const jobC = await jobIn(c.id, 'Disputed');
  const briefOpening = await read(jobC.briefHash, 'brief', c.customer, 'customer', briefC);
  for (const [label, hash, opening] of [
    ['brief', jobC.briefHash, briefOpening],
    ['Delivery', deliveryC.hash, deliveryC.opening],
    ['Dispute statement', statement.hash, statement.opening],
    ['response', response.hash, response.opening],
  ] as const) {
    await api(`/api/market/documents/${hash}/reveal`, { body: { opening } });
    console.log(`   revealed the ${label}`);
  }
  const { cases, committee } = await api<{ cases: DisputeCase[]; committee: { account: string; address: Hex } | null }>('/api/market/committee');
  if (!committee) throw new Error('FAIL: the app names no Committee account (MARKET_COMMITTEE_ACCOUNT)');
  const disputeCase = cases.find((k) => k.job.id === String(c.id));
  assert(!!disputeCase && disputeCase.documents.length === 4, `the Committee page lists Job #${c.id} with its four documents`);
  for (const d of disputeCase!.documents) assert(verifyReveal(disputeCase!.job, d, d.opening) === 'verified', `the Committee verifies the revealed ${d.kind}`);

  const prepared = prepareRuling({ job: disputeCase!.job, customerBps: RULING_BPS, reason: 'Two of five votes covered: 40% back to the Customer.', escrow: market.escrow, committeeAccount: committee.account });
  if ('error' in prepared) throw new Error(`FAIL: ${prepared.error}`);
  const { split } = prepared.ruling;
  if (!existsSync(`${repoRoot}scripts/committee/node_modules`)) throw new Error('FAIL: install the Committee signer first: (cd scripts/committee && npm ci)');
  const [customerBefore, providerBeforeC] = await Promise.all([balance(c.key.account.address), balance(provider.account.address)]);
  console.log('   two of the three Committee keys sign the Ruling');
  const signed = JSON.parse(
    execFileSync(process.execPath, [COMMITTEE_SCRIPT, 'execute', COMMITTEE_KEYS, committee.account, market.escrow, prepared.ruling.calldata, '2'], { cwd: repoRoot, encoding: 'utf8' }).trim().split('\n').pop()!,
  ) as { hash: Hex; status: string; threshold: number; signers: number };
  console.log(`   rule: ${link(signed.hash)}`);
  assert(signed.status === 'SUCCESS' && signed.signers === 2 && signed.threshold === 2, 'the Committee account ruled with 2 of its 3 keys');
  r = (await pub.waitForTransactionReceipt({ hash: signed.hash, timeout: 120_000 })) as TransactionReceipt;
  const ruled = events(r, 'JobRuled')[0];
  assert(ruled?.customerBps === RULING_BPS && ruled?.reason === prepared.ruling.reason, `Ruling on Job #${c.id}: ${RULING_BPS / 100}% to the Customer, with its reason`);
  assert(events(r, 'JobRefunded')[0]?.amount === split.toCustomer, `the Customer key gets ${fmt(split.toCustomer)} with no fee`);
  const paid = events(r, 'JobReleased')[0];
  assert(paid?.amount === split.toProvider && paid?.fee === split.fee, `the Provider gets ${fmt(split.toProvider)} after a ${fmt(split.fee)} Platform Fee`);
  assert(transfers(r).some((t) => isAddressEqual(t.to, feeAddress) && t.value === split.fee), 'the Ruling\'s Platform Fee went to the fee address');
  assert((await balanceIs(c.key.account.address, customerBefore + split.toCustomer)) === customerBefore + split.toCustomer, "the Customer key's balance grew by its share");
  assert((await balanceIs(provider.account.address, providerBeforeC + split.toProvider)) === providerBeforeC + split.toProvider, "the Provider's Member key's balance grew by its share");
  const ruledJob = await jobIn(c.id, 'Ruled');
  assert(ruledJob.customerBps === RULING_BPS && ruledJob.rulingReason === prepared.ruling.reason, 'the app shows the Ruling and its public reason');
  await reputationIs(provider.name, start, { jobsCompleted: 1, reviewCount: 1, scoreSum: REVIEW.score, disputesLost: 1 }, 'the Ruling');
  await shieldBack({ key: c.key, amount: split.toCustomer });

  console.log(`\nProvider ${provider.name}: Jobs #${a.id} (released, reviewed), #${b.id} (declined, refund shielded), #${c.id} (ruled ${RULING_BPS / 100}/${100 - RULING_BPS / 100}, share shielded)`);
}
