// Server-side MIST: the reserve's half of a join, and each agent's own MIST
// identity (derived from its key), which receives private pay-to-.eth notes.
import 'server-only';
import { bytesToHex, hexToBytes, keccak256, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { MistClient, decapsulate, deriveUkx, managerKeys, ownerOf, secretOf, type ManagerApproval, type MistCallbacks, type StorageAdapter } from '@mistcash/sdk';
import { loadProver, type FullProverAdapter } from '@mistcash/sdk/prover';
import { inboxKeys } from '@/lib/shared/receive';
import { parseWallet, serializeWallet } from '@/lib/shared/wallet';
import { coreAbi, mistChain, serverChainAdapter } from './chain';
import { db, type AgentRow } from './db';
import { env } from './env';
import { decrypt } from './secrets';

export const ME = 'me (MIST)';

let proverP: Promise<FullProverAdapter> | undefined;
/** The Node prover, loaded once per process (~20 MB wasm). */
export function prover(): Promise<FullProverAdapter> {
  return (proverP ??= loadProver().catch((e) => {
    proverP = undefined;
    throw e;
  }));
}

// ── Reserve join service ───────────────────────────────────────────────────

const manager = () => managerKeys(env().reserveAdminKey);
export const managerPublicKey = () => manager().publicKey;

export interface JoinRequestJson {
  cipherText: Hex;
  reserve: Hex;
  mistAddr: string;
}

/** Unlock the member's key exchange and sign the membership leaf as a USERS holder. */
export async function approveJoin(req: JoinRequestJson): Promise<ManagerApproval> {
  const signer = privateKeyToAccount(env().reserveAdminKey);
  const p = await prover();
  const ukx = deriveUkx(decapsulate(hexToBytes(req.cipherText), manager().secretKey), req.reserve, req.mistAddr);
  const leaf = BigInt(await p.hash2(req.mistAddr, ukx));
  const { publicClient } = mistChain();
  // An idle anvil's latest block can be hours old; its next block takes the wall clock.
  const now = BigInt(Math.floor(Date.now() / 1000));
  const chainTime = (await publicClient.getBlock()).timestamp;
  const deadline = (chainTime > now ? chainTime : now) + 3600n;
  const digest = await publicClient.readContract({
    address: env().book.registrar,
    abi: coreAbi,
    functionName: 'registerUserDigest',
    args: [req.reserve, leaf, signer.address, deadline],
  });
  return { ukx, signer: signer.address, deadline, signature: await signer.sign({ hash: digest }) };
}

// ── Agent MIST identity ────────────────────────────────────────────────────

/** StorageAdapter over the kv table, for used key indices. */
function kvStore(prefix: string): StorageAdapter {
  return {
    get: (key) => (db().prepare('SELECT value FROM kv WHERE key = ?').get(`${prefix}:${key}`) as { value: string } | undefined)?.value ?? null,
    set: (key, value) => {
      db().prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(`${prefix}:${key}`, value);
    },
  };
}

export const agentKey = (agent: Pick<AgentRow, 'encrypted_private_key'>) => decrypt(agent.encrypted_private_key) as Hex;

/** The agent's MIST note owner and inbox key, published in its `mist.receive`. */
export async function agentReceive(privateKey: Hex) {
  const secret = secretOf(ME, privateKey, keccak256);
  const owner = await ownerOf(ME, { secret, hash2: (await prover()).hash2 });
  return { owner, inbox: inboxKeys(privateKey) };
}

/** A MistClient acting for the agent: its EOA sends deposits and joins, the relayer sends spends. */
export async function agentClient(agent: AgentRow, callbacks?: MistCallbacks) {
  const pk = agentKey(agent);
  const account = privateKeyToAccount(pk);
  const secret = secretOf(ME, pk, keccak256);
  const e = env();
  const store = kvStore(`agent:${agent.id}`);
  const client = new MistClient({
    book: e.book,
    chainId: e.chainId,
    chain: serverChainAdapter(account),
    prover: await prover(),
    store,
    secretOf: () => secret,
    // A `0x` name is a note owner: an address, or a MIST owner field as hex.
    addressOf: (name) => (name.startsWith('0x') ? (name as Hex) : account.address),
    callbacks,
  });
  const saved = parseWallet(agent.mist_wallet);
  client.notes = saved.notes;
  client.ukx = saved.ukx;
  await client.restoreKeyIndices();
  const save = () => {
    db().prepare('UPDATE agents SET mist_wallet = ? WHERE id = ?').run(serializeWallet(client), agent.id);
  };
  const ensureMember = async () => {
    if (await client.isMember(e.book.reserve, ME)) return;
    await client.join({ id: ME, reserve: e.book.reserve, managerPublicKey: managerPublicKey(), managerSide: (r) => approveJoin({ ...r, cipherText: bytesToHex(r.cipherText) }) });
    save();
  };
  return { client, account, secret, save, ensureMember };
}
