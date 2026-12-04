import { HttpError, body, consoleOwner, handle, json } from '@/lib/server/http';
import { AgentService } from '@/lib/server/services/agent';
import { parseToken } from '@/lib/server/chain';

interface CreateBody {
  name: string;
  /** Optional MCP host binding: the agent this device and path will run as. */
  device?: string;
  path?: string;
  maxPerTx: string | number;
  dailyLimit: string | number;
}

/** Create an agent: EOA + policy, optionally bound to an MCP host (device + path). */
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
    const row = await AgentService.create({ ownerHash, name: String(b.name ?? '').toLowerCase(), device: b.device?.trim() || null, path: b.path?.trim() || null, maxPerTx, dailyLimit });
    return json(await AgentService.view(row), { status: 201 });
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
});

/** The console owner's agents, with live balances and spend usage. */
export const GET = handle(async (req: Request) => {
  const agents = AgentService.listForOwner(consoleOwner(req));
  return json({ agents: await Promise.all(agents.map((a) => AgentService.view(a))) });
});
