import { HttpError, body, handle, json } from '@/lib/server/http';
import { MarketDocuments } from '@/lib/server/services/market-documents';

/** Sealed documents on a Job after its brief. Query: `job`, the Job id. */
export const GET = handle(async (req: Request) => {
  const job = new URL(req.url).searchParams.get('job');
  if (!job) throw new HttpError(400, 'Name the Job: ?job=<id>.');
  return json({ documents: MarketDocuments.forJob(job) });
});

/** Store a sealed document, signed by its author's acting key. */
export const POST = handle(async (req: Request) => {
  const input = await body<Record<string, unknown>>(req);
  return json({ document: await MarketDocuments.store(input ?? {}) }, { status: 201 });
});
