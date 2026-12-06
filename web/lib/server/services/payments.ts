// Agent payments: every one passes PolicyService before the agent's key signs.
import 'server-only';
import { encodeFunctionData, erc20Abi, getAddress, isAddress, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { rand } from '@mistcash/sdk';
import { fromUnits } from '@/lib/shared/config';
import { ownerName, seal, type NoteOpening } from '@/lib/shared/receive';
import { balances, forgetBalances, formatToken, parseToken, sendFrom, tokenInfo } from '../chain';
import { db, now, type AgentRow } from '../db';
import { env } from '../env';
import { agentClient, agentKey } from '../mist';
import { AgentService } from './agent';
import { EnsService } from './ens';
import { check } from './policy';

export class PolicyError extends Error {
  constructor(
    message: string,
    readonly remaining: number,
  ) {
    super(message);
  }
}

async function units(amount: string | number): Promise<number> {
  let u: bigint;
  try {
    u = await parseToken(amount);
  } catch {
    throw new PolicyError(`Invalid amount: ${amount}`, 0);
  }
  return Number(u);
}

export async function enforce(agent: AgentRow, amount: number) {
  const { decimals, symbol } = await tokenInfo();
  const r = check(agent, amount, (u) => `${fromUnits(u, decimals)} ${symbol}`);
  if (!r.ok) throw new PolicyError(r.reason, r.remaining);
}

/** Store a sealed note opening for `name`'s holder. */
export function deliver(name: string, envelope: unknown) {
  db().prepare('INSERT INTO inbox (ens_name, envelope, created_at) VALUES (?, ?, ?)').run(name.toLowerCase(), JSON.stringify(envelope), now());
}

/** Runs a write the agent signs, naming an empty gas tank as the reason it fails. */
export async function withGas<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (/insufficient (funds|balance)|INSUFFICIENT_PAYER_BALANCE/i.test((e as Error).message)) {
      throw new PolicyError(`The agent wallet is out of ${env().nativeSymbol} for gas: its owner tops it up from the dashboard.`, 0);
    }
    throw e;
  }
}

/** A token transfer signed by the agent's key; returns the tx hash. */
async function transferFrom(agent: AgentRow, to: string, amount: number): Promise<Hex> {
  const account = privateKeyToAccount(agentKey(agent));
  const sent = await withGas(() =>
    sendFrom(account, {
      to: env().book.token,
      data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [getAddress(to), BigInt(amount)] }),
    }),
  );
  forgetBalances(to);
  return sent.receipt.transactionHash;
}

export const PaymentService = {
  /** A USDC transfer from the agent's EOA: `send_usdc`, or an x402 settlement. */
  async transfer(agent: AgentRow, to: string, amountUsdc: string | number, type: 'transfer' | 'x402' = 'transfer') {
    if (!isAddress(to)) throw new PolicyError(`Not an address: ${to}`, 0);
    const amount = await units(amountUsdc);
    await enforce(agent, amount);
    const txHash = await transferFrom(agent, to, amount);
    AgentService.recordSpend(AgentService.get(agent.id)!, type, getAddress(to), amount, txHash);
    return { txHash, amount };
  },

  /**
   * The owner takes tokens out of the agent's wallet. It is the owner acting,
   * not the agent, so the agent's caps do not apply and today's spend is unchanged.
   */
  async ownerWithdraw(agent: AgentRow, to: string, amountTokens: string | number) {
    if (!isAddress(to)) throw new PolicyError(`Not an address: ${to}`, 0);
    const amount = await units(amountTokens);
    if (amount <= 0) throw new PolicyError('Enter an amount above zero.', 0);
    const { usdc } = await balances(agent.address as Hex);
    if (BigInt(amount) > usdc) throw new PolicyError(`The agent wallet holds ${await formatToken(usdc)}.`, 0);
    const txHash = await transferFrom(agent, to, amount);
    AgentService.log(agent.id, 'withdraw', getAddress(to), amount, txHash);
    return { txHash, amount };
  },

  /**
   * Pay a .eth name through MIST: the agent deposits a note owned by the
   * name's MIST owner and seals its opening to the name's inbox. On chain the
   * deposit names no recipient.
   */
  async payEns(agent: AgentRow, ensName: string, amountUsdc: string | number) {
    const amount = await units(amountUsdc);
    await enforce(agent, amount);
    const target = await EnsService.resolve(ensName);
    if (!target) throw new PolicyError(`${ensName} does not resolve.`, 0);
    const r = target.mistReceive;
    if (!r) throw new PolicyError(`${target.name} has no mist.receive record.`, 0);
    const e = env();
    if (r.chainId !== e.chainId || r.reserve.toLowerCase() !== e.book.reserve.toLowerCase()) {
      throw new PolicyError(`${target.name} receives on another MIST deployment.`, 0);
    }
    let txHash = '' as Hex;
    const { client } = await agentClient(agent, {
      onTx: ({ functionName, receipt }) => {
        if (functionName === 'deposit') txHash = receipt.transactionHash;
      },
    });
    const note = await withGas(() => client.deposit({ reserve: e.book.reserve, id: ownerName(r.owner), amount: BigInt(amount), blinding: rand() }));
    const opening: NoteOpening = { reserve: note.reserve, amount: note.amount.toString(), blinding: note.blinding, hash: note.hash!, txIndex: note.txIndex };
    deliver(target.name, await seal(r.inbox, opening));
    AgentService.recordSpend(AgentService.get(agent.id)!, 'private_pay', target.name, amount, txHash);
    return { txHash, amount, name: target.name };
  },
};
