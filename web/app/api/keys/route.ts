import { body, consoleOwner, handle, json } from '@/lib/server/http';
import { KeyService } from '@/lib/server/services/keys';

/** The console owner's MCP API keys (never the keys themselves). */
export const GET = handle(async (req: Request) => json({ keys: KeyService.list(consoleOwner(req)) }));

/** A new MCP API key, returned once. */
export const POST = handle(async (req: Request) => {
  const owner = consoleOwner(req);
  const { label = '' } = await body<{ label?: string }>(req);
  return json(KeyService.create(owner, String(label)), { status: 201 });
});
