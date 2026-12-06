import 'server-only';
import { agentAuth, consoleOwner } from './http';
import { AgentService } from './services/agent';
import { MemberService } from './services/members';

/**
 * The Member names a marketplace caller holds. An agent (API key plus device
 * and path headers) holds its own ENS name. The console holds its owner's own
 * Member name and the ENS names of the agents the owner runs.
 */
export async function callerMembers(req: Request): Promise<string[]> {
  if (req.headers.get('authorization')) {
    const agent = await agentAuth(req);
    return agent.ens_subname ? [agent.ens_subname] : [];
  }
  const owner = consoleOwner(req);
  const human = MemberService.forOwner(owner)?.name;
  return [...(human ? [human] : []), ...AgentService.listForOwner(owner).flatMap((a) => (a.ens_subname ? [a.ens_subname] : []))];
}
