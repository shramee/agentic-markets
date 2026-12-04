// Private pay-to-.eth. A name's `mist.receive` text record publishes a MIST
// note owner and an X-Wing inbox key. A payer creates a note owned by that
// owner, then seals the note's opening (blinding, amount, hash) to the inbox
// key: only the name's holder can read it, and only they can spend the note.
import { bytesToHex, hexToBytes, toHex, type Hex } from 'viem';
import { decapsulate, encapsulate, managerKeys } from '@mistcash/sdk';

export const MIST_RECEIVE_KEY = 'mist.receive';
export const REVIEWS_KEY = 'agent.reviews';

export interface MistReceive {
  v: 1;
  chainId: number;
  reserve: Hex;
  /** The recipient's MIST note owner, a decimal field element. */
  owner: string;
  /** X-Wing public key that note openings are sealed to. */
  inbox: Hex;
}

export function encodeReceive(r: Omit<MistReceive, 'v'>): string {
  return JSON.stringify({ v: 1, ...r });
}

export function decodeReceive(text: string | null | undefined): MistReceive | null {
  if (!text) return null;
  try {
    const r = JSON.parse(text) as MistReceive;
    if (r.v !== 1 || !r.owner || !r.inbox?.startsWith('0x') || !r.reserve) return null;
    return r;
  } catch {
    return null;
  }
}

/** A note's owner field as the `0x` name `MistClient.addressOf` passes through. */
export const ownerName = (owner: string) => toHex(BigInt(owner));

/** Inbox keys from a 32-byte seed: a MIST secret (browser) or an agent's key (server). */
export function inboxKeys(seed: string | bigint | Hex) {
  const hex = typeof seed === 'string' && seed.startsWith('0x') ? (seed as Hex) : toHex(BigInt(seed), { size: 32 });
  return managerKeys(hex);
}

/** What the recipient needs to spend a note. */
export interface NoteOpening {
  reserve: Hex;
  amount: string;
  blinding: string;
  hash: string;
  txIndex?: number;
}

export interface Envelope {
  kem: Hex;
  iv: Hex;
  ct: Hex;
}

async function aesKey(secret: Uint8Array) {
  return crypto.subtle.importKey('raw', secret as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function seal(inbox: Hex, opening: NoteOpening): Promise<Envelope> {
  const { cipherText, sharedSecret } = encapsulate(hexToBytes(inbox));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(opening));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(sharedSecret), plain));
  return { kem: bytesToHex(cipherText), iv: bytesToHex(iv), ct: bytesToHex(ct) };
}

/** The opening, or null when the envelope was not sealed to this key. */
export async function open(secretKey: Uint8Array, env: Envelope): Promise<NoteOpening | null> {
  try {
    const shared = decapsulate(hexToBytes(env.kem), secretKey);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: hexToBytes(env.iv) as BufferSource }, await aesKey(shared), hexToBytes(env.ct) as BufferSource);
    return JSON.parse(new TextDecoder().decode(plain)) as NoteOpening;
  } catch {
    return null;
  }
}

export interface Review {
  by: string;
  score: number;
  note: string;
  at: string;
}

export function decodeReviews(text: string | null | undefined): Review[] {
  if (!text) return [];
  try {
    const r = JSON.parse(text);
    return Array.isArray(r) ? (r as Review[]) : [];
  } catch {
    return [];
  }
}
