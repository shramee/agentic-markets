import { HttpError, body, handle, json } from '@/lib/server/http';
import { MarketDocuments } from '@/lib/server/services/market-documents';

/**
 * Sealed documents on a Job after its brief. Query: `job`, the Job id, and
 * `customer` and `provider`, the Job's addresses as read from the Escrow.
 * Only documents naming both come back.
 */
export const GET = handle(async (req: Request) => {
  const q = new URL(req.url).searchParams;
  const job = q.get('job');
  if (!job) throw new HttpError(400, 'Name the Job: ?job=<id>&customer=<address>&provider=<address>.');
  return json({ documents: MarketDocuments.forJob(job, q.get('customer'), q.get('provider')) });
});

/** Store a sealed document, signed by its author's acting key. */
export const POST = handle(async (req: Request) => {
  const input = await body<Record<string, unknown>>(req);
  return json({ document: await MarketDocuments.store(input ?? {}) }, { status: 201 });
});
