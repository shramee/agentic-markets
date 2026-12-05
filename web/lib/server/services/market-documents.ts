// MarketDocuments: Job documents sealed to both parties, keyed by the hash
// the Escrow records. The app stores only envelopes until a party reveals an
// opening to the Committee; a reveal is accepted only when it hashes to the
// stored document's hash.
import 'server-only';
import { getAddress, isAddress, recoverMessageAddress, type Hex } from 'viem';
import {
  AUTHOR,
  MAX_BODY_BYTES,
  documentHash,
  storeMessage,
  validateHeader,
  validateOpening,
  type DocumentKind,
  type DocumentOpening,
  type JobDocumentView,
  type Party,
} from '../../shared/market-documents';
import type { Envelope } from '../../shared/receive';
import { db, now, type JobDocumentRow } from '../db';
import { MarketError } from './market';

const PARTIES: Party[] = ['customer', 'provider'];
/** An X-Wing public key is 1216 bytes; its KEM ciphertext 1120. */
const INBOX_HEX = 2 + 2 * 1216;
const KEM_HEX = 2 + 2 * 1120;
const IV_HEX = 2 + 2 * 12;
/** Room for the largest body after JSON escaping, plus the other fields and the GCM tag. */
const MAX_CT_HEX = 2 + 2 * (6 * MAX_BODY_BYTES + 1024);

const isHex = (v: unknown, min: number, max = min): v is Hex =>
  typeof v === 'string' && v.length >= min && v.length <= max && /^0x[0-9a-fA-F]*$/.test(v) && v.length % 2 === 0;
const isHash = (v: unknown): v is Hex => isHex(v, 66);
const isEnvelope = (e: unknown): e is Envelope => {
  const x = e as Partial<Envelope> | null;
  return !!x && isHex(x.kem, KEM_HEX) && isHex(x.iv, IV_HEX) && isHex(x.ct, 2 + 2 * 17, MAX_CT_HEX);
};

const view = (r: JobDocumentRow): JobDocumentView => ({
  hash: r.hash as Hex,
  kind: r.kind as DocumentKind,
  jobId: r.job_id,
  customer: r.customer as Hex,
  provider: r.provider as Hex,
  author: AUTHOR[r.kind as DocumentKind],
  inboxes: { customer: r.customer_inbox as Hex, provider: r.provider_inbox as Hex },
  envelopes: { customer: JSON.parse(r.customer_envelope) as Envelope, provider: JSON.parse(r.provider_envelope) as Envelope },
  revealed: r.revealed !== null,
  createdAt: r.created_at,
});

const row = (hash: string) => db().prepare('SELECT * FROM job_documents WHERE hash = ?').get(hash.toLowerCase()) as JobDocumentRow | undefined;

export const MarketDocuments = {
  /**
   * Stores a sealed document. Its author (the Customer for a brief or
   * Revision, the Provider for a Delivery or response) signs `storeMessage(hash)`
   * with the acting key the document names. Store it before sending its hash
   * on chain; a hash is stored once.
   */
  async store(input: Record<string, unknown>): Promise<JobDocumentView> {
    if (!isHash(input.hash)) throw new MarketError(400, 'hash is 32 bytes of hex.');
    const hash = input.hash.toLowerCase() as Hex;
    const checked = validateHeader(input);
    if ('error' in checked) throw new MarketError(400, checked.error);
    const h = checked.header;
    const inboxes = (input.inboxes ?? {}) as Record<Party, unknown>;
    const envelopes = (input.envelopes ?? {}) as Record<Party, unknown>;
    for (const p of PARTIES) {
      if (!isHex(inboxes[p], INBOX_HEX)) throw new MarketError(400, `inboxes.${p} is an X-Wing public key.`);
      if (!isEnvelope(envelopes[p])) throw new MarketError(400, `envelopes.${p} is a malformed envelope.`);
    }
    if (!isHex(input.signature, 132)) throw new MarketError(400, 'signature is a 65-byte signature.');
    const author = AUTHOR[h.kind];
    let signer: string;
    try {
      signer = await recoverMessageAddress({ message: storeMessage(hash), signature: input.signature });
    } catch {
      throw new MarketError(400, 'signature does not recover.');
    }
    if (signer !== h[author]) throw new MarketError(403, `A ${h.kind} is stored by the ${author}, ${h[author]}.`);
    if (row(hash)) throw new MarketError(409, 'This document is already stored.');
    const env = envelopes as Record<Party, Envelope>;
    const pick = (e: Envelope) => JSON.stringify({ kem: e.kem, iv: e.iv, ct: e.ct });
    db()
      .prepare(
        `INSERT INTO job_documents (hash, kind, job_id, customer, provider, customer_inbox, provider_inbox,
           customer_envelope, provider_envelope, signature, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(hash, h.kind, h.jobId, h.customer, h.provider, inboxes.customer as Hex, inboxes.provider as Hex, pick(env.customer), pick(env.provider), input.signature, now());
    return view(row(hash)!);
  },

  get(hash: string): JobDocumentView | undefined {
    const r = isHash(hash) ? row(hash) : undefined;
    return r && view(r);
  },

  /**
   * The documents on a Job after its brief, oldest first: only those naming the
   * Job's Customer and Provider as the caller reads them from the Escrow. A
   * brief is found by the hash the Job records.
   */
  forJob(jobId: string, customer: unknown, provider: unknown): JobDocumentView[] {
    if (typeof jobId !== 'string' || !/^[1-9][0-9]{0,77}$/.test(jobId)) throw new MarketError(400, 'job is a decimal Job id.');
    if (typeof customer !== 'string' || !isAddress(customer) || typeof provider !== 'string' || !isAddress(provider)) {
      throw new MarketError(400, "customer and provider are the Job's addresses.");
    }
    return (
      db()
        .prepare('SELECT * FROM job_documents WHERE job_id = ? AND customer = ? AND provider = ? ORDER BY created_at, rowid')
        .all(jobId, getAddress(customer), getAddress(provider)) as unknown as JobDocumentRow[]
    ).map(view);
  },

  /**
   * Records a party's reveal of a stored document. Only the opening sealed in
   * it hashes to `hash`, so only the Customer or the Provider can reveal it.
   */
  reveal(hash: string, input: unknown): JobDocumentView {
    const current = isHash(hash) ? row(hash) : undefined;
    if (!current) throw new MarketError(404, 'No such document.');
    const checked = validateOpening(input);
    if ('error' in checked) throw new MarketError(400, checked.error);
    const o = checked.opening;
    if (o.kind !== current.kind || o.jobId !== current.job_id || o.customer !== current.customer || o.provider !== current.provider) {
      throw new MarketError(400, "The opening's kind, Job or parties differ from the stored document's.");
    }
    if (documentHash(o) !== current.hash) throw new MarketError(400, 'The opening does not match the document hash.');
    db().prepare('UPDATE job_documents SET revealed = ?, revealed_at = ? WHERE hash = ?').run(JSON.stringify(checked.opening), now(), current.hash);
    return view(row(current.hash)!);
  },

  /** The opening a party revealed, for the Committee to check against the Job with `checkReveal`. */
  revealed(hash: string): DocumentOpening | null {
    const r = isHash(hash) ? row(hash) : undefined;
    return r?.revealed ? (JSON.parse(r.revealed) as DocumentOpening) : null;
  },
};
