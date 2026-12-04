// AgentService: ephemeral agent EOAs, their keys (encrypted at rest), API
// keys, gas drips, spend logs, and each agent's shielded inbox.
import 'server-only';
import { randomUUID } from 'node:crypto';
import { bytesToHex, parseEther, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { validLabel } from '@/lib/shared/names';
import { encodeReceive, open, MIST_RECEIVE_KEY, REVIEWS_KEY, type Envelope } from '@/lib/shared/receive';
import { acceptOpening } from '@/lib/shared/wallet';
import { balances, formatToken, mistChain, sendFrom } from '../chain';
import { db, now, type AgentRow, type TxLogRow, type TxType } from '../db';
import { env } from '../env';
import { ME, agentClient, agentKey, agentReceive } from '../mist';
import { encrypt, newApiKey, sha256 } from '../secrets';
import { EnsService } from './ens';
import { remaining, spentToday, validLimits } from './policy';

export interface CreateAgentInput {
  ownerHash: string;
  name: string;
  maxPerTx: number;
  dailyLimit: number;
}

export interface AgentView {
  id: string;
  name: string;
  ensSubname: string | null;
  address: Hex;
  maxPerTx: number;
  dailyLimit: number;
  spentToday: number;
  remainingDailyLimit: number;
  balanceUsdc: string;
  balanceNative: string;
  shieldedUsdc: string;
  createdAt: string;
  logs: TxLogRow[];
}

const get = (id: string) => db().prepare('SELECT * FROM agents WHERE id = ?').get(id) as AgentRow | undefined;

export const AgentService = {
  get,

  byApiKey(apiKey: string): AgentRow | undefined {
    return db().prepare('SELECT * FROM agents WHERE api_key_hash = ?').get(sha256(apiKey)) as AgentRow | undefined;
  },

  byEnsName(name: string): AgentRow | undefined {
    return db().prepare('SELECT * FROM agents WHERE ens_subname = ?').get(name.toLowerCase()) as AgentRow | undefined;
  },

  listForOwner(ownerHash: string): AgentRow[] {
    return db().prepare('SELECT * FROM agents WHERE owner_hash = ? ORDER BY created_at DESC').all(ownerHash) as unknown as AgentRow[];
  },

  /** Fresh EOA + policy + gas, and `<name>.<parent>` when ENS is on. Returns the API key once. */
  async create(input: CreateAgentInput) {
    const limitsError = validLimits(input.maxPerTx, input.dailyLimit);
    if (limitsError) throw new Error(limitsError);
    if (!validLabel(input.name)) throw new Error('Names are 3–32 characters: a-z, 0-9 and inner hyphens.');
    if (db().prepare('SELECT 1 FROM agents WHERE owner_hash = ? AND name = ?').get(input.ownerHash, input.name)) {
      throw new Error(`You already have an agent named ${input.name}.`);
    }
    const pk = generatePrivateKey();
    const account = privateKeyToAccount(pk);
    const e = env();
    let ensSubname: string | null = null;
    if (e.ens) {
      const { owner, inbox } = await agentReceive(pk);
      ensSubname = await EnsService.register(input.name, account.address, {
        [MIST_RECEIVE_KEY]: encodeReceive({ chainId: e.chainId, reserve: e.book.reserve, owner, inbox: bytesToHex(inbox.publicKey) }),
        [REVIEWS_KEY]: '[]',
      });
    }
    const apiKey = newApiKey();
    const id = randomUUID();
    const at = now();
    db()
      .prepare(
        `INSERT INTO agents (id, owner_hash, name, ens_subname, address, encrypted_private_key, api_key_hash,
          max_per_tx, daily_limit, spent_today, last_reset_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(id, input.ownerHash, input.name, ensSubname, account.address, encrypt(pk), sha256(apiKey), input.maxPerTx, input.dailyLimit, at, at);
    await AgentService.dripGas(account.address);
    return { agentId: id, name: input.name, ensSubname, address: account.address, apiKey };
  },

  /** Native gas from the relayer, so the agent can sign its own transfers. */
  async dripGas(address: Hex) {
    await sendFrom(mistChain().relayer, { to: address, value: parseEther(env().gasDrip) });
  },

  rotateApiKey(id: string): string {
    const apiKey = newApiKey();
    db().prepare('UPDATE agents SET api_key_hash = ? WHERE id = ?').run(sha256(apiKey), id);
    return apiKey;
  },

  updatePolicy(id: string, maxPerTx: number, dailyLimit: number) {
    const err = validLimits(maxPerTx, dailyLimit);
    if (err) throw new Error(err);
    db().prepare('UPDATE agents SET max_per_tx = ?, daily_limit = ? WHERE id = ?').run(maxPerTx, dailyLimit, id);
  },

  /** Record a spend against today's window (the caller ran the policy check). */
  recordSpend(agent: AgentRow, type: TxType, to: string, amount: number, txHash: string) {
    const at = new Date();
    const counted = type === 'fund' ? spentToday(agent, at) : spentToday(agent, at) + amount;
    db().prepare('UPDATE agents SET spent_today = ?, last_reset_at = ? WHERE id = ?').run(counted, at.toISOString(), agent.id);
    AgentService.log(agent.id, type, to, amount, txHash);
  },

  log(agentId: string, type: TxType, to: string, amount: number, txHash: string) {
    db()
      .prepare('INSERT INTO tx_logs (agent_id, type, to_target, amount, tx_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(agentId, type, to, amount, txHash, now());
  },

  logs(agentId: string, limit = 20): TxLogRow[] {
    return db().prepare('SELECT * FROM tx_logs WHERE agent_id = ? ORDER BY id DESC LIMIT ?').all(agentId, limit) as unknown as TxLogRow[];
  },

  /** Read the agent's inbox and add every payment sealed to it as a shielded note. */
  async syncInbox(agent: AgentRow) {
    if (!agent.ens_subname) return agent;
    const envelopes = db().prepare('SELECT envelope FROM inbox WHERE ens_name = ? ORDER BY id').all(agent.ens_subname) as { envelope: string }[];
    if (!envelopes.length) return agent;
    const { secretKey } = (await agentReceive(agentKey(agent))).inbox;
    const fresh = get(agent.id)!;
    const { client, save } = await agentClient(fresh);
    let added = false;
    for (const { envelope } of envelopes) {
      const opening = await open(secretKey, JSON.parse(envelope) as Envelope);
      if (opening && (await acceptOpening(client, mistChain().publicClient, ME, opening, env().startBlock))) added = true;
    }
    if (added) save();
    return get(agent.id)!;
  },

  /** Shielded inbox balance, in USDC base units. */
  async shieldedBalance(agent: AgentRow): Promise<bigint> {
    const { client } = await agentClient(agent);
    return client.total(client.unspent(env().book.reserve, ME));
  },

  /** Withdraw the whole shielded inbox to the agent's EOA (one ZK spend, relayed). */
  async sweepInbox(agent: AgentRow) {
    const synced = await AgentService.syncInbox(agent);
    const { client, save, ensureMember, account } = await agentClient(synced);
    const amount = client.total(client.unspent(env().book.reserve, ME));
    if (amount === 0n) throw new Error('The shielded inbox is empty.');
    await ensureMember();
    try {
      const { receipt } = await client.spend({ id: ME, reserve: env().book.reserve, amount: 0n, withdraw: amount, withdrawTo: account.address });
      AgentService.log(agent.id, 'fund', `${agent.name} inbox`, Number(amount), receipt.transactionHash);
      return { txHash: receipt.transactionHash, amount };
    } finally {
      save();
    }
  },

  async view(agent: AgentRow): Promise<AgentView> {
    const synced = await AgentService.syncInbox(agent);
    const [{ usdc, native }, shielded] = await Promise.all([balances(synced.address as Hex), AgentService.shieldedBalance(synced)]);
    const { formatEther } = await import('viem');
    return {
      id: synced.id,
      name: synced.name,
      ensSubname: synced.ens_subname,
      address: synced.address as Hex,
      maxPerTx: synced.max_per_tx,
      dailyLimit: synced.daily_limit,
      spentToday: spentToday(synced),
      remainingDailyLimit: remaining(synced),
      balanceUsdc: await formatToken(usdc),
      balanceNative: formatEther(native),
      shieldedUsdc: await formatToken(shielded),
      createdAt: synced.created_at,
      logs: AgentService.logs(synced.id),
    };
  },
};
