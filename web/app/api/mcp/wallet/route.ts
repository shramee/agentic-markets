import { agentAuth, handle, json } from '@/lib/server/http';
import { AgentService } from '@/lib/server/services/agent';
import { formatToken, tokenInfo } from '@/lib/server/chain';

export const GET = handle(async (req: Request) => {
  const v = await AgentService.view(await agentAuth(req));
  return json({
    name: v.name,
    device: v.device,
    path: v.path,
    ensSubname: v.ensSubname,
    address: v.address,
    balanceUsdc: v.balanceUsdc,
    balanceHbar: v.balanceNative,
    shieldedUsdc: v.shieldedUsdc,
    token: (await tokenInfo()).symbol,
    maxPerTx: await formatToken(v.maxPerTx),
    dailyLimit: await formatToken(v.dailyLimit),
    remainingDailyLimit: await formatToken(v.remainingDailyLimit),
  });
});
