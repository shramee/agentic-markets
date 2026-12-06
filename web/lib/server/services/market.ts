// MarketService: Providers' Services in the app database. A Service belongs
// to one Member name; only a caller who holds that name changes it.
import 'server-only';
import { randomUUID } from 'node:crypto';
import { validateTerms, type ServiceSearch, type ServiceTag, type ServiceTerms, type ServiceView } from '../../shared/market';
import { db, now, type ServiceRow } from '../db';

/** An error the route layer returns as-is: `handle` reads `status`. */
export class MarketError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const view = (r: ServiceRow): ServiceView => ({
  id: r.id,
  provider: r.provider,
  title: r.title,
  description: r.description,
  price: r.price,
  deliveryHours: r.delivery_hours,
  briefInstructions: r.brief_instructions,
  tags: JSON.parse(r.tags) as ServiceTag[],
  paused: r.paused === 1,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const row = (id: string) => db().prepare('SELECT * FROM services WHERE id = ?').get(id) as ServiceRow | undefined;

/** The Member name `requested` names, when the caller holds it; with none requested, the caller's only name. */
export function resolveProvider(members: string[], requested?: unknown): string {
  if (requested !== undefined && requested !== null && requested !== '') {
    if (typeof requested !== 'string') throw new MarketError(400, 'provider must be a Member name.');
    const name = requested.trim().toLowerCase();
    if (!members.includes(name)) throw new MarketError(403, `You do not hold the Member name ${name}.`);
    return name;
  }
  if (members.length === 1) return members[0];
  throw new MarketError(
    members.length ? 400 : 403,
    members.length ? 'Name the provider: you hold more than one Member name.' : 'You hold no Member name to sell under.',
  );
}

/** Escapes LIKE wildcards so search words match literally. */
const like = (w: string) => `%${w.replace(/[\\%_]/g, '\\$&')}%`;

export const MarketService = {
  get(id: string): ServiceView | undefined {
    const r = row(id);
    return r && view(r);
  },

  /** A new Service under `provider`, which the caller must hold. */
  create(members: string[], input: Record<string, unknown>): ServiceView {
    const provider = resolveProvider(members, input.provider);
    const checked = validateTerms(input);
    if ('error' in checked) throw new MarketError(400, checked.error);
    const t = checked.terms as ServiceTerms;
    const id = randomUUID();
    const at = now();
    db()
      .prepare(
        `INSERT INTO services (id, provider, title, description, price, delivery_hours, brief_instructions, tags, paused, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(id, provider, t.title, t.description, t.price, t.deliveryHours, t.briefInstructions, JSON.stringify(t.tags), at, at);
    return view(row(id)!);
  },

  /** Edits terms and/or pauses or resumes a Service the caller owns. Funded Jobs keep the terms they were funded with. */
  update(members: string[], id: string, input: Record<string, unknown>): ServiceView {
    const current = row(id);
    if (!current) throw new MarketError(404, 'No such Service.');
    if (!members.includes(current.provider)) throw new MarketError(403, 'This Service belongs to another Member.');
    if (input.provider !== undefined && String(input.provider).trim().toLowerCase() !== current.provider) {
      throw new MarketError(400, 'A Service cannot move to another Provider.');
    }
    if (input.paused !== undefined && typeof input.paused !== 'boolean') throw new MarketError(400, 'paused is true or false.');
    const checked = validateTerms(input, true);
    if ('error' in checked) throw new MarketError(400, checked.error);
    const t = checked.terms;
    const next = {
      title: t.title ?? current.title,
      description: t.description ?? current.description,
      price: t.price ?? current.price,
      delivery_hours: t.deliveryHours ?? current.delivery_hours,
      brief_instructions: t.briefInstructions ?? current.brief_instructions,
      tags: t.tags ? JSON.stringify(t.tags) : current.tags,
      paused: input.paused === undefined ? current.paused : input.paused ? 1 : 0,
    };
    db()
      .prepare(
        `UPDATE services SET title = ?, description = ?, price = ?, delivery_hours = ?, brief_instructions = ?,
           tags = ?, paused = ?, updated_at = ? WHERE id = ?`,
      )
      .run(next.title, next.description, next.price, next.delivery_hours, next.brief_instructions, next.tags, next.paused, now(), id);
    return view(row(id)!);
  },

  /** Every Member name with a Service. */
  providers(): string[] {
    return (db().prepare('SELECT DISTINCT provider FROM services').all() as { provider: string }[]).map((r) => r.provider);
  },

  /** Services matching the search; paused ones only when `includePaused`, and only those of `onlyProviders` when given. */
  list(search: ServiceSearch, includePaused = false, onlyProviders?: string[]): ServiceView[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (!includePaused) where.push('paused = 0');
    if (onlyProviders) {
      where.push(`provider IN (${onlyProviders.map(() => '?').join(', ') || 'NULL'})`);
      args.push(...onlyProviders);
    }
    if (search.provider) {
      where.push('provider = ?');
      args.push(search.provider);
    }
    if (search.tag) {
      where.push('EXISTS (SELECT 1 FROM json_each(services.tags) WHERE value = ?)');
      args.push(search.tag);
    }
    for (const w of search.words) {
      where.push(
        `(lower(title) LIKE ? ESCAPE '\\' OR lower(description) LIKE ? ESCAPE '\\' OR provider LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\')`,
      );
      args.push(like(w), like(w), like(w), like(w));
    }
    const order = { newest: 'created_at DESC', price_asc: 'price ASC, created_at DESC', price_desc: 'price DESC, created_at DESC' }[search.sort];
    const sql = `SELECT * FROM services ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ${order}, rowid DESC LIMIT ? OFFSET ?`;
    return (db().prepare(sql).all(...args, search.limit, search.offset) as unknown as ServiceRow[]).map(view);
  },
};
