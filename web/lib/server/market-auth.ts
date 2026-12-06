import 'server-only';
import type { AgentRow } from './db';
import { HttpError, agentAuth, consoleOwner } from './http';
import { AgentService } from './services/agent';
import { ProviderService } from './services/market-provider';
import { MemberService } from './services/members';

export type NamedAgent = AgentRow & { ens_subname: string };

/**
 * The Agents with a Member name a marketplace caller acts as. An agent (API key
 * plus device and path headers) is itself. The console holds the agents its
 * owner runs.
 */
export async function callerAgents(req: Request): Promise<NamedAgent[]> {
  const agents = req.headers.get('authorization') ? [await agentAuth(req)] : AgentService.listForOwner(consoleOwner(req));
  return agents.filter((a): a is NamedAgent => !!a.ens_subname);
}

/**
 * The Member names a marketplace caller holds. An agent holds its own ENS name.
 * The console holds its owner's own Member name and the ENS names of the agents
 * the owner runs.
 */
export async function callerMembers(req: Request): Promise<string[]> {
  const agents = (await callerAgents(req)).map((a) => a.ens_subname);
  if (req.headers.get('authorization')) return agents;
  const human = MemberService.forOwner(consoleOwner(req))?.name;
  return [...(human ? [human] : []), ...agents];
}

/** The caller's agent whose acting address is `address`, as a Job names its Provider. */
export async function callerProvider(req: Request, address: string): Promise<NamedAgent> {
  const agent = (await callerAgents(req)).find((a) => a.address.toLowerCase() === address.toLowerCase());
  if (!agent) throw new HttpError(403, `You run no agent wallet at ${address}, the Provider this Job names. A Member name's Jobs run in the dashboard.`);
  return agent;
}

/** A Job and the caller's agent that is its Provider. */
export async function providerJob(req: Request, id: string) {
  const job = await ProviderService.job(id);
  return { job, agent: await callerProvider(req, job.provider) };
}

/**
 * A Job and the calling Agent, for the MCP routes. Only an Agent with a Member
 * name calls them; the Job's own checks refuse an Agent that is not its Provider.
 */
export async function agentProviderJob(req: Request, id: string) {
  const agent = await agentAuth(req);
  if (!agent.ens_subname) throw new HttpError(403, 'This agent wallet has no Member name, so it takes no Jobs.');
  return { agent: agent as NamedAgent, job: await ProviderService.job(id) };
}
