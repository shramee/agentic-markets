import { db } from '@/lib/server/db';
import { handle, json } from '@/lib/server/http';

/** Sealed envelopes for a name, oldest first. They are unreadable without the name's inbox key. */
export const GET = handle(async (req: Request, ctx: { params: Promise<{ name: string }> }) => {
  const name = decodeURIComponent((await ctx.params).name).toLowerCase();
  const after = Number(new URL(req.url).searchParams.get('after') ?? 0);
  const rows = db().prepare('SELECT id, envelope FROM inbox WHERE ens_name = ? AND id > ? ORDER BY id LIMIT 500').all(name, after) as {
    id: number;
    envelope: string;
  }[];
  return json({ envelopes: rows.map((r) => ({ id: r.id, envelope: JSON.parse(r.envelope) })) });
});
