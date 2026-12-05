import 'server-only';
import { agentAuth, consoleOwner } from './http';
import { AgentService } from './services/agent';

/**
 * The Member names a marketplace caller holds. An agent (API key plus device
 * and path headers) holds its own ENS name. The console holds the ENS names of
 * the agents its owner runs.
 */
export async function callerMembers(req: Request): Promise<string[]> {
  if (req.headers.get('authorization')) {
    const agent = await agentAuth(req);
    return agent.ens_subname ? [agent.ens_subname] : [];
  }
  return AgentService.listForOwner(consoleOwner(req)).flatMap((a) => (a.ens_subname ? [a.ens_subname] : []));
}
