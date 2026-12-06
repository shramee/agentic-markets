import { type Hex } from 'viem';
import { forgetBalances, mistChain } from '@/lib/server/chain';
import { db } from '@/lib/server/db';
import { env } from '@/lib/server/env';
import { HttpError, body, handle, json, ownedAgent } from '@/lib/server/http';
import { AgentService } from '@/lib/server/services/agent';
import { paidTo } from '@/lib/shared/relay';

/**
 * Log a treasury withdrawal into the agent's EOA, read back from its receipt: the
 * tokens it paid the agent and the gas the router bought for it. A top-up of gas
 * alone is a fund of 0 tokens.
 */
export const POST = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const agent = ownedAgent(req, (await ctx.params).id);
  const { txHash } = await body<{ txHash: Hex }>(req);
  if (db().prepare('SELECT 1 FROM tx_logs WHERE tx_hash = ? AND agent_id = ?').get(txHash, agent.id)) {
    throw new HttpError(409, 'Already logged.');
  }
  const receipt = await mistChain().publicClient.getTransactionReceipt({ hash: txHash });
  const paid = paidTo(receipt.logs, { token: env().book.token, router: env().relay.router, recipient: agent.address as Hex });
  if (paid.token === 0n && paid.native === 0n) throw new HttpError(400, 'That transaction paid this agent nothing.');
  AgentService.log(agent.id, 'fund', 'MIST treasury', Number(paid.token), txHash);
  forgetBalances(agent.address);
  return json({ amount: paid.token, native: paid.native });
});
