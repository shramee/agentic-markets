// What a Provider does with a Job: read its sealed documents, check its terms
// against their Services, accept or decline it, deliver, and answer a Dispute.
// The steps run against a `ProviderSigner` (the acting key that holds the
// Member name's inbox and signs for it) and a `DocumentStore`, so the same
// code serves an Agent, whose key the app server holds, and a human, whose
// Member key the browser derives.
import { bytesToHex, getAddress, isAddressEqual, type Address, type Hex } from 'viem';
import type { ServiceView } from './market';
import {
  checkReveal,
  openDocument,
  sealAndStoreDocument,
  type DocumentKind,
  type JobDocumentView,
  type StoreDocumentRequest,
} from './market-documents';
import type { JobView } from './market-jobs';

/** An error with the HTTP status a route returns it under. */
export class ProviderError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

// ── Terms ──────────────────────────────────────────────────────────────────

export interface TermsCheck {
  ok: boolean;
  /** The Service whose price and delivery time the Job carries. */
  matched: ServiceView | null;
  /** One line per Service that differs, or why there is nothing to compare. */
  problems: string[];
}

const hoursOf = (seconds: number) => (seconds % 3600 === 0 ? `${seconds / 3600}h` : `${seconds}s`);

/**
 * The Escrow takes a Job's price and delivery time from the Customer, so a
 * Job can carry terms its Provider never listed. A Job matches when one of the
 * Provider's Services (paused ones too) has its price and delivery time.
 * `format` renders a price in base units for the messages.
 */
export function checkTerms(job: Pick<JobView, 'price' | 'deliveryTime'>, services: ServiceView[], format: (units: string | number) => string): TermsCheck {
  const matched = services.find((s) => String(s.price) === job.price && s.deliveryHours * 3600 === job.deliveryTime) ?? null;
  if (matched) return { ok: true, matched, problems: [] };
  if (!services.length) return { ok: false, matched: null, problems: ['You list no Service to compare this Job with.'] };
  const problems = services.map((s) => {
    const diffs: string[] = [];
    if (String(s.price) !== job.price) diffs.push(`price ${format(job.price)} on chain, ${format(s.price)} listed`);
    if (s.deliveryHours * 3600 !== job.deliveryTime) diffs.push(`delivery ${hoursOf(job.deliveryTime)} on chain, ${s.deliveryHours}h listed`);
    return `${s.title}: ${diffs.join('; ')}`;
  });
  return { ok: false, matched: null, problems };
}

// ── What a Job allows ──────────────────────────────────────────────────────

export type JobAction = 'accept' | 'decline' | 'deliver' | 'respond';

/** The Provider's open actions on a Job at `at` (unix seconds), each with its last second. */
export function jobActions(job: JobView, at: number): { action: JobAction; until: number }[] {
  if (job.status === 'Funded' && job.acceptBy !== null && at <= job.acceptBy) {
    return [
      { action: 'accept', until: job.acceptBy },
      { action: 'decline', until: job.acceptBy },
    ];
  }
  if (job.status === 'Accepted' && job.deliverBy !== null && at <= job.deliverBy) return [{ action: 'deliver', until: job.deliverBy }];
  if (job.status === 'Disputed' && !job.responseHash && job.respondBy !== null && at <= job.respondBy) {
    return [{ action: 'respond', until: job.respondBy }];
  }
  return [];
}

function requireAction(job: JobView, action: JobAction, at: number) {
  if (jobActions(job, at).some((a) => a.action === action)) return;
  throw new ProviderError(409, `Job #${job.id} is ${job.status}: it cannot be ${{ accept: 'accepted', decline: 'declined', deliver: 'delivered', respond: 'answered' }[action]} now.`);
}

// ── Documents ──────────────────────────────────────────────────────────────

/** The acting key a Provider signs and opens documents with. */
export interface ProviderSigner {
  /** The acting address MemberRegistry binds the Provider's Member name to. */
  address: Address;
  /** The X-Wing inbox keys of the Member name. */
  inbox: { publicKey: Uint8Array; secretKey: Uint8Array };
  signMessage(message: string): Promise<Hex>;
  /** Sends one of the Escrow's Provider writes and resolves with its hash once it is mined. */
  writeEscrow(functionName: 'accept' | 'decline' | 'deliver' | 'respond', args: readonly unknown[]): Promise<Hex>;
}

export interface DocumentStore {
  get(hash: Hex): Promise<JobDocumentView | null>;
  store(request: StoreDocumentRequest): Promise<unknown>;
}

export interface DocumentRef {
  label: string;
  kind: DocumentKind;
  hash: Hex;
}

/** The sealed documents a Job's on-chain fields point at, in the order a Job produces them. */
export function documentRefs(job: JobView): DocumentRef[] {
  const refs: DocumentRef[] = [{ label: 'Brief', kind: 'brief', hash: job.briefHash }];
  if (job.deliveryHash) refs.push({ label: 'Delivery', kind: 'delivery', hash: job.deliveryHash });
  if (job.revisionHash) refs.push({ label: 'Revision note', kind: 'revision', hash: job.revisionHash });
  if (job.disputeHash) refs.push({ label: 'Dispute statement', kind: 'dispute', hash: job.disputeHash });
  if (job.responseHash) refs.push({ label: 'Your response', kind: 'response', hash: job.responseHash });
  return refs;
}

export interface OpenedDocument extends DocumentRef {
  /** `ok`: opened and checked against the Job and the hash on chain. */
  state: 'ok' | 'missing' | 'unreadable';
  body: string | null;
}

/** Opens every document of the Job with the Provider's inbox, checking each against the hash and parties the Escrow holds. */
export async function openJobDocuments(signer: ProviderSigner, store: DocumentStore, job: JobView): Promise<OpenedDocument[]> {
  return Promise.all(
    documentRefs(job).map(async (ref): Promise<OpenedDocument> => {
      const doc = await store.get(ref.hash);
      if (!doc) return { ...ref, state: 'missing', body: null };
      const opening = await openDocument(signer.inbox.secretKey, doc.envelopes.provider, ref.kind, ref.hash);
      const parties = { jobId: BigInt(job.id), customer: job.customer, provider: job.provider };
      if (!opening || !checkReveal(opening, parties, ref.kind, ref.hash)) return { ...ref, state: 'unreadable', body: null };
      return { ...ref, state: 'ok', body: opening.body };
    }),
  );
}

async function sealToBothParties(signer: ProviderSigner, store: DocumentStore, job: JobView, kind: 'delivery' | 'response', body: string): Promise<Hex> {
  const brief = await store.get(job.briefHash);
  if (!brief || !isAddressEqual(brief.customer, job.customer) || !isAddressEqual(brief.provider, job.provider)) {
    throw new ProviderError(409, `Job #${job.id}'s brief is not stored for this Customer and Provider, so there is no Customer inbox to seal to.`);
  }
  const sealed = await sealAndStoreDocument({
    kind,
    jobId: BigInt(job.id),
    customer: getAddress(job.customer),
    provider: getAddress(job.provider),
    body,
    inboxes: { customer: brief.inboxes.customer, provider: bytesToHex(signer.inbox.publicKey) },
    signMessage: signer.signMessage,
    store: (request) => store.store(request),
  })
  return sealed.hash;;
}

/** A Job as its Provider sees it. */
export interface ProviderJob {
  job: JobView;
  terms: TermsCheck;
  actions: { action: JobAction; until: number }[];
  documents: OpenedDocument[];
}

/** The Job as its Provider sees it: terms check, what is open at chain time `at`, and its documents opened with the signer's inbox. */
export async function viewJob(c: { signer: ProviderSigner; store: DocumentStore; job: JobView; services: ServiceView[]; format: (units: string | number) => string; at: number }): Promise<ProviderJob> {
  return {
    job: c.job,
    terms: checkTerms(c.job, c.services, c.format),
    actions: jobActions(c.job, c.at),
    documents: await openJobDocuments(c.signer, c.store, c.job),
  };
}

// ── Actions ────────────────────────────────────────────────────────────────

function requireProvider(signer: ProviderSigner, job: JobView) {
  if (!isAddressEqual(signer.address, job.provider)) {
    throw new ProviderError(403, `Job #${job.id} names ${job.provider} as its Provider, not ${signer.address}.`);
  }
}

export interface ProviderCall {
  signer: ProviderSigner;
  store: DocumentStore;
  job: JobView;
  /** Chain time in unix seconds (the latest block's), the clock the Escrow's windows run on. */
  at: number;
}

/**
 * Accepts the Job, which starts its delivery deadline. When its terms match
 * none of the Provider's Services, it is refused unless `acceptTerms` says the
 * Provider takes them as they are.
 */
export async function acceptJob(c: ProviderCall & { terms: TermsCheck; acceptTerms?: boolean; /** Whether the caller can take the terms as they are. Default true. */ canAcceptTerms?: boolean }): Promise<{ txHash: Hex }> {
  requireProvider(c.signer, c.job);
  requireAction(c.job, 'accept', c.at);
  if (!c.terms.ok && !c.acceptTerms) {
    const hint = c.canAcceptTerms === false ? 'Decline it.' : 'Decline it, or accept with acceptTerms to take them as they are.';
    throw new ProviderError(409, `Job #${c.job.id} carries terms none of your Services list: ${c.terms.problems.join(' | ')}. ${hint}`);
  }
  return { txHash: await c.signer.writeEscrow('accept', [BigInt(c.job.id)]) };
}

/** Declines the Job; the Customer is refunded in full. */
export async function declineJob(c: ProviderCall): Promise<{ txHash: Hex }> {
  requireProvider(c.signer, c.job);
  requireAction(c.job, 'decline', c.at);
  return { txHash: await c.signer.writeEscrow('decline', [BigInt(c.job.id)]) };
}

function requireBody(body: unknown, label: string): string {
  if (typeof body !== 'string' || !body.trim()) throw new ProviderError(400, `${label} is required.`);
  return body;
}

/** Seals a Delivery to both parties, stores it, then records its hash on the Job. */
export async function deliverJob(c: ProviderCall & { body: unknown }): Promise<{ txHash: Hex; deliveryHash: Hex }> {
  const body = requireBody(c.body, 'The Delivery');
  requireProvider(c.signer, c.job);
  requireAction(c.job, 'deliver', c.at);
  const deliveryHash = await sealToBothParties(c.signer, c.store, c.job, 'delivery', body);
  return { deliveryHash, txHash: await c.signer.writeEscrow('deliver', [BigInt(c.job.id), deliveryHash]) };
}

/** Seals a Dispute response to both parties, stores it, then records its hash on the Job. */
export async function respondToDispute(c: ProviderCall & { body: unknown }): Promise<{ txHash: Hex; responseHash: Hex }> {
  const body = requireBody(c.body, 'The response');
  requireProvider(c.signer, c.job);
  requireAction(c.job, 'respond', c.at);
  const responseHash = await sealToBothParties(c.signer, c.store, c.job, 'response', body);
  return { responseHash, txHash: await c.signer.writeEscrow('respond', [BigInt(c.job.id), responseHash]) };
}
