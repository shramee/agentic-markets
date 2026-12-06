import { HttpError, agentAuth, handle, json } from '@/lib/server/http';
import { ProviderService } from '@/lib/server/services/market-provider';
import { JOB_STATUSES, intParam, type JobStatus } from '@/lib/shared/market-jobs';

/**
 * The calling Agent's Jobs as a Provider, newest first, each with its terms
 * check, open actions and opened documents. Query: `status` (comma-separated),
 * `job` (one Job's number), `limit`.
 */
export const GET = handle(async (req: Request) => {
  const agent = await agentAuth(req);
  if (!agent.ens_subname) throw new HttpError(403, 'This agent wallet has no Member name, so it takes no Jobs.');
  const q = new URL(req.url).searchParams;
  const statuses: JobStatus[] = [];
  for (const s of (q.get('status') ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const known = JOB_STATUSES.find((k) => k.toLowerCase() === s.toLowerCase());
    if (!known) throw new HttpError(400, `status is any of: ${JOB_STATUSES.join(', ')}.`);
    statuses.push(known);
  }
  const limit = intParam(q.get('limit'), 'limit', 20, 1, 100);
  if (typeof limit === 'object') throw new HttpError(400, limit.error);
  const jobs = await ProviderService.list({ ...agent, ens_subname: agent.ens_subname }, { statuses, jobId: q.get('job') ?? undefined, limit });
  return json({ jobs });
});
