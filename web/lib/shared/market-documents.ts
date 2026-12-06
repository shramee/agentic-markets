// Job documents: briefs, Revision notes, Deliveries, Dispute responses and
// Dispute statements.
// Each is sealed to both parties' X-Wing inbox keys with the private
// pay-to-.eth envelope, stored in the app, and committed to on chain by its
// document hash. A party who opens a document checks it against that hash;
// in a Dispute either party reveals the opening and the Committee checks the
// same hash against the Job.
//
// Document hash (Solidity-compatible):
//
//   keccak256(abi.encode(
//     keccak256("mist.market.document.v1"),
//     uint8   kind,      // 0 brief, 1 revision, 2 delivery, 3 response, 4 dispute
//     uint256 jobId,     // 0 for a brief, which is sealed before its Job exists
//     address customer,  // the Job's Customer key
//     address provider,  // the Provider's acting address on the Job
//     bytes32 salt,      // 32 random bytes, so short documents cannot be guessed
//     bytes32 keccak256(bytes(body))  // the body as UTF-8
//   ))
import { encodeAbiParameters, getAddress, isAddress, keccak256, stringToHex, toHex, type Address, type Hex } from 'viem';
import { open, seal, type Envelope } from './receive';

export const DOCUMENT_KINDS = ['brief', 'revision', 'delivery', 'response', 'dispute'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export type Party = 'customer' | 'provider';

/** Who writes each kind: the Customer briefs, asks for a Revision and states a Dispute; the Provider delivers and responds. */
export const AUTHOR: Record<DocumentKind, Party> = { brief: 'customer', revision: 'customer', delivery: 'provider', response: 'provider', dispute: 'customer' };

/** A document body is at most 64 KiB of UTF-8. */
export const MAX_BODY_BYTES = 64 * 1024;

const DOMAIN = keccak256(stringToHex('mist.market.document.v1'));

/** Everything a document hash commits to, and what each party's envelope holds. */
export interface DocumentOpening {
  v: 1;
  kind: DocumentKind;
  /** Decimal Job id; "0" for a brief. */
  jobId: string;
  customer: Address;
  provider: Address;
  salt: Hex;
  body: string;
}

/** The Job fields a document is checked against, as the Escrow stores them. */
export interface JobParties {
  jobId: bigint;
  customer: Address;
  provider: Address;
}

export function documentHash(d: Omit<DocumentOpening, 'v'>): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'uint8' }, { type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'bytes32' }, { type: 'bytes32' }],
      [DOMAIN, DOCUMENT_KINDS.indexOf(d.kind), BigInt(d.jobId), d.customer, d.provider, d.salt, keccak256(stringToHex(d.body))],
    ),
  );
}

const bodyBytes = (body: string) => new TextEncoder().encode(body).length;

/** The fields that place a document on a Job. */
export type DocumentHeader = Pick<DocumentOpening, 'kind' | 'jobId' | 'customer' | 'provider'>;

/** Checks a document's kind, Job and parties, or returns an error message. Addresses come back checksummed. */
export function validateHeader(x: unknown): { header: DocumentHeader } | { error: string } {
  const o = x as Partial<DocumentHeader> | null;
  if (!o || typeof o !== 'object') return { error: 'Expected a document.' };
  if (!DOCUMENT_KINDS.includes(o.kind as DocumentKind)) return { error: `kind is one of: ${DOCUMENT_KINDS.join(', ')}.` };
  if (typeof o.jobId !== 'string' || !/^(0|[1-9][0-9]{0,77})$/.test(o.jobId) || BigInt(o.jobId) >= 2n ** 256n) {
    return { error: 'jobId is a decimal Job id.' };
  }
  if ((o.kind === 'brief') !== (o.jobId === '0')) return { error: 'A brief has jobId 0; every other document names its Job.' };
  if (typeof o.customer !== 'string' || !isAddress(o.customer) || typeof o.provider !== 'string' || !isAddress(o.provider)) {
    return { error: 'customer and provider are addresses.' };
  }
  return { header: { kind: o.kind as DocumentKind, jobId: o.jobId, customer: getAddress(o.customer), provider: getAddress(o.provider) } };
}

/** Checks an opening's shape, or returns an error message. Addresses come back checksummed. */
export function validateOpening(x: unknown): { opening: DocumentOpening } | { error: string } {
  const o = x as Partial<DocumentOpening> | null;
  if (!o || typeof o !== 'object' || o.v !== 1) return { error: 'Expected a version 1 document opening.' };
  const h = validateHeader(o);
  if ('error' in h) return h;
  if (typeof o.salt !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(o.salt)) return { error: 'salt is 32 bytes of hex.' };
  if (typeof o.body !== 'string' || !o.body.trim()) return { error: 'body is required.' };
  // A lone surrogate encodes as U+FFFD, so different bodies would hash alike.
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(o.body)) return { error: 'body is not well-formed text.' };
  if (bodyBytes(o.body) > MAX_BODY_BYTES) return { error: `body is at most ${MAX_BODY_BYTES} bytes.` };
  return { opening: { v: 1, ...h.header, salt: o.salt.toLowerCase() as Hex, body: o.body } };
}

/** A document sealed to both parties: what the author stores and puts on chain. */
export interface SealedDocument {
  hash: Hex;
  opening: DocumentOpening;
  envelopes: Record<Party, Envelope>;
}

/**
 * Seals `body` to the Customer's and the Provider's inbox keys. Put `hash` on
 * chain; store `envelopes` in the app. `jobId` is 0n for a brief.
 */
export async function sealDocument(d: {
  kind: DocumentKind;
  jobId: bigint;
  customer: Address;
  provider: Address;
  body: string;
  inboxes: Record<Party, Hex>;
}): Promise<SealedDocument> {
  const checked = validateOpening({
    v: 1,
    kind: d.kind,
    jobId: d.jobId.toString(),
    customer: d.customer,
    provider: d.provider,
    salt: toHex(crypto.getRandomValues(new Uint8Array(32))),
    body: d.body,
  });
  if ('error' in checked) throw new Error(checked.error);
  const opening = checked.opening;
  const [customer, provider] = await Promise.all([seal(d.inboxes.customer, opening), seal(d.inboxes.provider, opening)]);
  return { hash: documentHash(opening), opening, envelopes: { customer, provider } };
}

/**
 * Opens an envelope with a party's inbox secret key. `kind` and `expectedHash`
 * come from the on-chain field the hash was read from (`briefHash`,
 * `revisionHash`, `deliveryHash`, `disputeHash` or the response hash). Returns the opening
 * only when it decrypts, is well formed, is of that kind and hashes to
 * `expectedHash`; null otherwise.
 */
export async function openDocument(secretKey: Uint8Array, envelope: Envelope, kind: DocumentKind, expectedHash: Hex): Promise<DocumentOpening | null> {
  const checked = validateOpening(await open<DocumentOpening>(secretKey, envelope));
  if ('error' in checked || checked.opening.kind !== kind) return null;
  return documentHash(checked.opening) === expectedHash.toLowerCase() ? checked.opening : null;
}

/**
 * The Committee's check of a revealed opening: it is of the `kind` the on-chain
 * field holds, hashes to the hash the Escrow recorded there, and names this
 * Job's Customer and Provider (and the Job itself, unless it is the brief).
 */
export function checkReveal(opening: DocumentOpening, job: JobParties, kind: DocumentKind, onchainHash: Hex): boolean {
  const checked = validateOpening(opening);
  if ('error' in checked) return false;
  const o = checked.opening;
  if (o.kind !== kind) return false;
  if (o.kind !== 'brief' && BigInt(o.jobId) !== job.jobId) return false;
  if (o.customer !== getAddress(job.customer) || o.provider !== getAddress(job.provider)) return false;
  return documentHash(o) === onchainHash.toLowerCase();
}

/** The message the author's acting key signs to store a document. */
export const storeMessage = (hash: Hex) => `Store MIST market document ${hash.toLowerCase()}`;

/** A stored document as the API returns it: sealed, never plaintext. */
export interface JobDocumentView {
  hash: Hex;
  kind: DocumentKind;
  /** Decimal Job id; "0" for a brief. */
  jobId: string;
  customer: Address;
  provider: Address;
  author: Party;
  /**
   * The inbox public keys the author sealed to. Later documents on a Job seal
   * to the Customer's inbox from the brief found by the Job's on-chain
   * `briefHash`, and to the Provider's from their Member name's `mist.receive`.
   */
  inboxes: Record<Party, Hex>;
  envelopes: Record<Party, Envelope>;
  /** True once a party has revealed the opening to the Committee. */
  revealed: boolean;
  createdAt: string;
}

/** What the author posts to store a sealed document. */
export interface StoreDocumentRequest {
  hash: Hex;
  kind: DocumentKind;
  jobId: string;
  customer: Address;
  provider: Address;
  inboxes: Record<Party, Hex>;
  envelopes: Record<Party, Envelope>;
  /** The author's acting key's signature over `storeMessage(hash)`. */
  signature: Hex;
}

/** The store request for a sealed document, signed by the author's acting key. */
export const storeRequest = (sealed: SealedDocument, inboxes: Record<Party, Hex>, signature: Hex): StoreDocumentRequest => ({
  hash: sealed.hash,
  kind: sealed.opening.kind,
  jobId: sealed.opening.jobId,
  customer: sealed.opening.customer,
  provider: sealed.opening.provider,
  inboxes,
  envelopes: sealed.envelopes,
  signature,
});

/**
 * Seals `body` to both inboxes, has the author's acting key sign the store
 * message, and stores the document. Returns the sealed document: its `hash`
 * goes on chain only after this resolves.
 */
export async function sealAndStoreDocument(c: {
  kind: DocumentKind;
  jobId: bigint;
  customer: Address;
  provider: Address;
  body: string;
  inboxes: Record<Party, Hex>;
  signMessage: (message: string) => Promise<Hex>;
  store: (request: StoreDocumentRequest) => Promise<unknown>;
}): Promise<SealedDocument> {
  const sealed = await sealDocument(c);
  await c.store(storeRequest(sealed, c.inboxes, await c.signMessage(storeMessage(sealed.hash))));
  return sealed;
}
