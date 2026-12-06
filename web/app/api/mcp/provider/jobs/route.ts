import { HttpError, agentAuth, handle, json } from '@/lib/server/http';
import { ProviderJobs } from '@/lib/server/services/market-provider';
import { JOB_STATUSES, intParam, type JobStatus } from '@/lib/shared/market-jobs';

/**
 * The calling Agent's Jobs, newest first, with the opened brief on Funded and
 * Accepted ones. Query: `status` (comma-separated), `job` (one Job's number), `limit`.
 */
export const GET = handle(async (req: Request) => {
  const agent = await agentAuth(req);
  const q = new URL(req.url).searchParams;
  const statuses: JobStatus[] = [];
  for (const s of (q.get('status') ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const known = JOB_STATUSES.find((k) => k.toLowerCase() === s.toLowerCase());
    if (!known) throw new HttpError(400, `status is any of: ${JOB_STATUSES.join(', ')}.`);
    statuses.push(known);
  }
  const limit = intParam(q.get('limit'), 'limit', 50, 1, 200);
  if (typeof limit === 'object') throw new HttpError(400, limit.error);
  return json({ jobs: await ProviderJobs.list(agent, { statuses, jobId: q.get('job') ?? undefined, limit }) });
});
