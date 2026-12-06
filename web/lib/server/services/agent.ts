// AgentService: ephemeral agent EOAs, their keys (encrypted at rest), API
// keys, spend logs, and each agent's shielded inbox.
import 'server-only';
import { randomUUID } from 'node:crypto';
import { bytesToHex, erc20Abi, formatEther, isAddressEqual, parseEther, parseEventLogs, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { hostName, validLabel } from '@/lib/shared/names';
import { encodeReceive, open, MIST_RECEIVE_KEY, type Envelope } from '@/lib/shared/receive';
import { acceptOpening } from '@/lib/shared/wallet';
import { balances, cachedBalances, forgetBalances, formatToken, mistChain } from '../chain';
import { db, now, type AgentRow, type TxLogRow, type TxType } from '../db';
import { env } from '../env';
import { ME, agentClient, agentKey, agentReceive } from '../mist';
import { quoteRelay } from '../relay';
import { encrypt } from '../secrets';
import { EnsService } from './ens';
import { MemberService } from './members';
import { remaining, spentToday, validLimits } from './policy';

export interface CreateAgentInput {
  ownerHash: string;
  name: string;
  /** Bind the agent to an MCP host's device name and agent path. */
  device?: string | null;
  path?: string | null;
  maxPerTx: number;
  dailyLimit: number;
}

export interface AgentView {
  id: string;
  name: string;
  ensSubname: string | null;
  device: string | null;
  path: string | null;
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

const creating = new Map<string, Promise<AgentRow>>();

/** `name`, or `name-2`, `name-3`… whichever this owner has not used. */
function freeName(ownerHash: string, name: string): string {
  const taken = (n: string) => !!db().prepare('SELECT 1 FROM agents WHERE owner_hash = ? AND name = ?').get(ownerHash, n);
  if (!taken(name)) return name;
  for (let i = 2; ; i++) {
    const n = `${name.slice(0, 32 - String(i).length - 1)}-${i}`;
    if (!taken(n)) return n;
  }
}

async function defaultCaps() {
  const { parseToken } = await import('../chain');
  return {
    maxPerTx: Number(await parseToken(process.env.AGENT_DEFAULT_MAX_PER_TX || '1')),
    dailyLimit: Number(await parseToken(process.env.AGENT_DEFAULT_DAILY_LIMIT || '10')),
  };
}

export const AgentService = {
  get,

  byEnsName(name: string): AgentRow | undefined {
    return db().prepare('SELECT * FROM agents WHERE ens_subname = ?').get(name.toLowerCase()) as AgentRow | undefined;
  },

  listForOwner(ownerHash: string): AgentRow[] {
    return db().prepare('SELECT * FROM agents WHERE owner_hash = ? ORDER BY created_at DESC').all(ownerHash) as unknown as AgentRow[];
  },

  /**
   * Fresh EOA + policy, and `<name>.<parent>` when ENS is on, bound to the EOA on
   * the MemberRegistry when the marketplace is deployed. Funding brings its gas.
   * The agent and its key are saved before its name is registered, so a name
   * that fails to finish is finished by creating the agent again.
   */
  async create(input: CreateAgentInput) {
    const limitsError = validLimits(input.maxPerTx, input.dailyLimit);
    if (limitsError) throw new Error(limitsError);
    if (!validLabel(input.name)) throw new Error('Names are 3–32 characters: a-z, 0-9 and inner hyphens.');
    const e = env();
    const existing = db().prepare('SELECT * FROM agents WHERE owner_hash = ? AND name = ?').get(input.ownerHash, input.name) as
      | AgentRow
      | undefined;
    if (existing && (existing.ens_subname || !e.ens)) throw new Error(`You already have an agent wallet named ${input.name}.`);
    let agent = existing;
    if (!agent) {
      if (e.ens && (await EnsService.isTaken(input.name))) throw new Error(`${input.name}.${EnsService.parent()} is taken.`);
      const pk = generatePrivateKey();
      const id = randomUUID();
      const at = now();
      db()
        .prepare(
          `INSERT INTO agents (id, owner_hash, name, ens_subname, device, path, address, encrypted_private_key,
            max_per_tx, daily_limit, spent_today, last_reset_at, created_at)
           VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        )
        .run(id, input.ownerHash, input.name, input.device ?? null, input.path ?? null, privateKeyToAccount(pk).address, encrypt(pk), input.maxPerTx, input.dailyLimit, at, at);
      agent = get(id)!;
    }
    if (!e.ens) return agent;
    try {
      const { owner, inbox } = await agentReceive(agentKey(agent));
      const name = await EnsService.register(agent.name, agent.address as Hex, {
        [MIST_RECEIVE_KEY]: encodeReceive({ chainId: e.chainId, reserve: e.book.reserve, owner, inbox: bytesToHex(inbox.publicKey) }),
      });
      db().prepare('UPDATE agents SET ens_subname = ? WHERE id = ?').run(name, agent.id);
    } catch (err) {
      throw new Error(`${agent.name} is saved, but its ENS name did not finish (${(err as Error).message}). Create it again with the same name to finish it.`);
    }
    // The name is the Agent's identity; the Hedera binding only gates selling. A
    // bind that fails here is retried when the Agent lists a Service.
    if (MemberService.enabled()) {
      await MemberService.bind(get(agent.id)!.ens_subname!, agent.address as Hex).catch((err) =>
        console.error(`Could not bind ${agent.name} on MemberRegistry: ${(err as Error).message}`),
      );
    }
    return get(agent.id)!;
  },

  /**
   * The agent an MCP host runs as: the owner's agent bound to this device
   * name and agent path, created (with default caps) on first contact.
   */
  async forHost(ownerHash: string, device: string, path: string): Promise<AgentRow> {
    const find = () =>
      db().prepare('SELECT * FROM agents WHERE owner_hash = ? AND device = ? AND path = ?').get(ownerHash, device, path) as AgentRow | undefined;
    const found = find();
    if (found) return found;
    const key = `${ownerHash}|${device}|${path}`;
    // One creation per host, however many first calls race in.
    let pending = creating.get(key);
    if (!pending) {
      pending = (async () => {
        const { maxPerTx, dailyLimit } = await defaultCaps();
        return AgentService.create({ ownerHash, name: freeName(ownerHash, hostName(device, path)), device, path, maxPerTx, dailyLimit });
      })().finally(() => creating.delete(key));
      creating.set(key, pending);
    }
    return pending;
  },

  /** Throws when another agent of the owner holds this binding. */
  bind(id: string, device: string | null, path: string | null) {
    db().prepare('UPDATE agents SET device = ?, path = ? WHERE id = ?').run(device, path, id);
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

  /**
   * Withdraw the whole shielded inbox to the agent's EOA: one ZK spend through
   * the RelayRouter, which pays the relayer out of it and, when the agent's
   * gas is below half of AGENT_GAS, buys AGENT_GAS for it.
   */
  async sweepInbox(agent: AgentRow) {
    const synced = await AgentService.syncInbox(agent);
    const { client, save, ensureMember, account } = await agentClient(synced);
    const e = env();
    const amount = client.total(client.unspent(e.book.reserve, ME));
    if (amount === 0n) throw new Error('The shielded inbox is empty.');
    const { native } = await balances(account.address);
    if (!(await client.isMember(e.book.reserve, ME)) && native === 0n) {
      throw new Error(`The agent wallet signs its own reserve join and holds no ${e.nativeSymbol}: top it up from its card first.`);
    }
    await ensureMember();
    const gas = native < parseEther(e.relay.agentGas) / 2n ? e.relay.agentGas : '0';
    const quote = await quoteRelay({ recipient: account.address, gas });
    if (BigInt(quote.terms.swapToFeeAmount) > amount) {
      throw new Error(`The inbox holds ${await formatToken(amount)}; relaying it swaps ${await formatToken(quote.terms.swapToFeeAmount)} for the fee.`);
    }
    try {
      const { receipt } = await client.spend({
        id: ME,
        reserve: e.book.reserve,
        amount: 0n,
        withdraw: amount,
        withdrawTo: quote.router,
        txPayload: BigInt(quote.payload),
      });
      // What reached the agent: the withdrawal less what the swap spent.
      const received = parseEventLogs({ abi: erc20Abi, logs: receipt.logs as never, eventName: 'Transfer' })
        .filter((l) => isAddressEqual(l.address, e.book.token) && isAddressEqual(l.args.to, account.address))
        .reduce((sum, l) => sum + l.args.value, 0n);
      AgentService.log(agent.id, 'fund', `${agent.name} inbox`, Number(received), receipt.transactionHash);
      return { txHash: receipt.transactionHash, amount: received, quote };
    } finally {
      save();
      forgetBalances(account.address);
    }
  },

  async view(agent: AgentRow): Promise<AgentView> {
    const synced = await AgentService.syncInbox(agent);
    const [{ usdc, native }, shielded] = await Promise.all([cachedBalances(synced.address as Hex), AgentService.shieldedBalance(synced)]);
    return {
      id: synced.id,
      name: synced.name,
      ensSubname: synced.ens_subname,
      device: synced.device,
      path: synced.path,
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
