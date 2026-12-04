// MistClient wallet state (notes, reserve key exchanges) as JSON, and the
// note-opening checks both the browser and the server run on inbox payments.
import { parseAbiItem, type Hex, type PublicClient } from 'viem';
import type { MistClient, Note } from '@mistcash/sdk';
import type { NoteOpening } from './receive';

const replacer = (_: string, v: unknown) => (typeof v === 'bigint' ? { $bigint: v.toString() } : v);
const reviver = (_: string, v: unknown) =>
  v && typeof v === 'object' && '$bigint' in v ? BigInt((v as { $bigint: string }).$bigint) : v;

export interface WalletState {
  notes: Note[];
  ukx: Record<string, string>;
}

export function serializeWallet(client: Pick<MistClient, 'notes' | 'ukx'>): string {
  return JSON.stringify({ notes: client.notes, ukx: client.ukx }, replacer);
}

export function parseWallet(json: string | null | undefined): WalletState {
  const w = JSON.parse(json || '{}', reviver) as Partial<WalletState>;
  return { notes: w.notes ?? [], ukx: w.ukx ?? {} };
}

const noteAppended = parseAbiItem('event NoteAppended(uint256 indexed index, uint256 indexed note, uint256 root)');

/** The note's tx index if the Chamber appended `hash`, else null. */
export async function findNote(client: PublicClient, chamber: Hex, hash: string, fromBlock = 0n): Promise<number | null> {
  const logs = await client.getLogs({ address: chamber, event: noteAppended, args: { note: BigInt(hash) }, fromBlock, toBlock: 'latest' });
  return logs.length ? Number(logs[0].args.index) : null;
}

/**
 * Adds an inbox payment to `client` as a spendable note of `id`, after
 * checking the Chamber holds it. Returns false for a duplicate or unknown note.
 */
export async function acceptOpening(
  client: MistClient,
  pub: PublicClient,
  id: string,
  opening: NoteOpening,
  fromBlock = 0n,
): Promise<boolean> {
  if (client.notes.some((n) => n.hash === opening.hash)) return false;
  if (opening.reserve.toLowerCase() !== client.book.reserve.toLowerCase()) return false;
  const txIndex = await findNote(pub, client.book.chamber, opening.hash, fromBlock);
  if (txIndex === null) return false;
  client.notes.push({ reserve: opening.reserve, id, blinding: opening.blinding, amount: BigInt(opening.amount), hash: opening.hash, txIndex, kind: 'received' });
  return true;
}
