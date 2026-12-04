import { agentAuth, handle, json } from '@/lib/server/http';
import { AgentService } from '@/lib/server/services/agent';
import { fromUnits } from '@/lib/shared/config';

export const GET = handle(async (req: Request) => {
  const v = await AgentService.view(agentAuth(req));
  return json({
    ensSubname: v.ensSubname,
    address: v.address,
    balanceUsdc: v.balanceUsdc,
    balanceHbar: v.balanceNative,
    shieldedUsdc: v.shieldedUsdc,
    maxPerTx: fromUnits(v.maxPerTx),
    dailyLimit: fromUnits(v.dailyLimit),
    remainingDailyLimit: fromUnits(v.remainingDailyLimit),
  });
});
