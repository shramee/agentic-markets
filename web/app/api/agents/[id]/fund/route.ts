import { isAddressEqual, parseEventLogs, erc20Abi, type Hex } from 'viem';
import { forgetBalances, mistChain } from '@/lib/server/chain';
import { db } from '@/lib/server/db';
import { env } from '@/lib/server/env';
import { HttpError, body, handle, json, ownedAgent } from '@/lib/server/http';
import { AgentService } from '@/lib/server/services/agent';

/** Log a treasury withdrawal into the agent's EOA, read back from its receipt. */
export const POST = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const agent = ownedAgent(req, (await ctx.params).id);
  const { txHash } = await body<{ txHash: Hex }>(req);
  if (db().prepare('SELECT 1 FROM tx_logs WHERE tx_hash = ? AND agent_id = ?').get(txHash, agent.id)) {
    throw new HttpError(409, 'Already logged.');
  }
  const receipt = await mistChain().publicClient.getTransactionReceipt({ hash: txHash });
  const amount = parseEventLogs({ abi: erc20Abi, logs: receipt.logs, eventName: 'Transfer' })
    .filter((l) => isAddressEqual(l.address, env().book.token) && isAddressEqual(l.args.to, agent.address as Hex))
    .reduce((s, l) => s + l.args.value, 0n);
  if (amount === 0n) throw new HttpError(400, 'That transaction paid this agent nothing.');
  AgentService.log(agent.id, 'fund', 'MIST treasury', Number(amount), txHash);
  forgetBalances(agent.address);
  return json({ amount });
});
