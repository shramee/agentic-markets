// Agent payments: every one passes PolicyService before the agent's key signs.
import 'server-only';
import { encodeFunctionData, erc20Abi, getAddress, isAddress, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { rand } from '@mistcash/sdk';
import { fromUnits } from '@/lib/shared/config';
import { ownerName, seal, type NoteOpening } from '@/lib/shared/receive';
import { parseToken, sendFrom, tokenInfo } from '../chain';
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

async function enforce(agent: AgentRow, amount: number) {
  const { decimals, symbol } = await tokenInfo();
  const r = check(agent, amount, (u) => `${fromUnits(u, decimals)} ${symbol}`);
  if (!r.ok) throw new PolicyError(r.reason, r.remaining);
}

/** Store a sealed note opening for `name`'s holder. */
export function deliver(name: string, envelope: unknown) {
  db().prepare('INSERT INTO inbox (ens_name, envelope, created_at) VALUES (?, ?, ?)').run(name.toLowerCase(), JSON.stringify(envelope), now());
}

export const PaymentService = {
  /** A USDC transfer from the agent's EOA: `send_usdc`, or an x402 settlement. */
  async transfer(agent: AgentRow, to: string, amountUsdc: string | number, type: 'transfer' | 'x402' = 'transfer') {
    if (!isAddress(to)) throw new PolicyError(`Not an address: ${to}`, 0);
    const amount = await units(amountUsdc);
    await enforce(agent, amount);
    const account = privateKeyToAccount(agentKey(agent));
    const sent = await sendFrom(account, {
      to: env().book.token,
      data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [getAddress(to), BigInt(amount)] }),
    });
    const txHash = sent.receipt.transactionHash;
    AgentService.recordSpend(AgentService.get(agent.id)!, type, getAddress(to), amount, txHash);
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
    const note = await client.deposit({ reserve: e.book.reserve, id: ownerName(r.owner), amount: BigInt(amount), blinding: rand() });
    const opening: NoteOpening = { reserve: note.reserve, amount: note.amount.toString(), blinding: note.blinding, hash: note.hash!, txIndex: note.txIndex };
    deliver(target.name, await seal(r.inbox, opening));
    AgentService.recordSpend(AgentService.get(agent.id)!, 'private_pay', target.name, amount, txHash);
    return { txHash, amount, name: target.name };
  },
};
