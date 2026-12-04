import { HttpError, body, consoleOwner, handle, json } from '@/lib/server/http';
import { AgentService } from '@/lib/server/services/agent';
import { parseToken } from '@/lib/server/chain';

interface CreateBody {
  subname: string;
  maxPerTx: string | number;
  dailyLimit: string | number;
}

/** Create an agent: EOA + ENS subname + policy. The API key is returned once. */
export const POST = handle(async (req: Request) => {
  const ownerHash = consoleOwner(req);
  const b = await body<CreateBody>(req);
  let maxPerTx: number, dailyLimit: number;
  try {
    maxPerTx = Number(await parseToken(b.maxPerTx));
    dailyLimit = Number(await parseToken(b.dailyLimit));
  } catch {
    throw new HttpError(400, 'maxPerTx and dailyLimit are USDC amounts.');
  }
  try {
    const created = await AgentService.create({ ownerHash, label: String(b.subname ?? '').toLowerCase(), maxPerTx, dailyLimit });
    return json(created, { status: 201 });
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});

/** The console owner's agents, with live balances and spend usage. */
export const GET = handle(async (req: Request) => {
  const agents = AgentService.listForOwner(consoleOwner(req));
  return json({ agents: await Promise.all(agents.map((a) => AgentService.view(a))) });
});
