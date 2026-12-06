import { beforeEach, describe, expect, it, vi } from 'vitest';

// The real database code and schema run on an in-memory SQLite file; only the
// server-only guard and the env read (which needs chain settings) are replaced.
vi.mock('server-only', () => ({}));
vi.mock('../env', () => ({ env: () => ({ databasePath: ':memory:' }) }));

import { db } from '../db';
import { namehash } from '../../shared/names';
import { parseSearch } from '../../shared/market';
import { HttpError } from '../http';
import { MarketIndexer } from './market-indexer';
import { MarketError, MarketService, resolveProvider } from './market';

const alice = 'alice.agent.mistcash.eth';
const bob = 'bob.agent.mistcash.eth';
const terms = {
  title: 'Summarize a paper',
  description: 'I read a paper and write a one-page summary.',
  price: 5_000_000,
  deliveryHours: 24,
  briefInstructions: 'Send the paper URL and the audience.',
  tags: ['writing', 'research'],
};
const list = (q = '', includePaused = false) => {
  const r = parseSearch(new URLSearchParams(q));
  if ('error' in r) throw new Error(r.error);
  return MarketService.list(r.search, includePaused);
};
const fail = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(MarketError);
    return e as MarketError;
  }
  throw new Error('Expected a MarketError');
};

beforeEach(() => {
  db().exec('DELETE FROM services');
  db().exec('DELETE FROM market_reputation');
});

/** Writes the index's copy of a Provider's counters. */
const score = (provider: string, jobsCompleted: number, reviewCount: number, scoreSum: number) =>
  db()
    .prepare('INSERT INTO market_reputation (namehash, jobs_completed, review_count, score_sum, disputes_lost, stale) VALUES (?, ?, ?, ?, 0, 0)')
    .run(namehash(provider).toLowerCase(), jobsCompleted, reviewCount, scoreSum);

describe('resolveProvider', () => {
  it('uses the only Member name when none is given', () => {
    expect(resolveProvider([alice])).toBe(alice);
  });

  it('needs a name when the caller holds several, and refuses one the caller lacks', () => {
    expect(fail(() => resolveProvider([alice, bob])).status).toBe(400);
    expect(resolveProvider([alice, bob], bob)).toBe(bob);
    expect(resolveProvider([alice], ' Alice.Agent.MistCash.eth ')).toBe(alice);
    expect(fail(() => resolveProvider([alice], bob)).status).toBe(403);
  });

  it('refuses a caller with no Member name', () => {
    expect(fail(() => resolveProvider([])).status).toBe(403);
    expect(fail(() => resolveProvider([], alice)).status).toBe(403);
  });
});

describe('MarketService create', () => {
  it('stores a Service under the caller\'s Member name, live', () => {
    const s = MarketService.create([alice], terms);
    expect(s).toMatchObject({ provider: alice, ...terms, paused: false });
    expect(MarketService.get(s.id)).toEqual(s);
  });

  it('refuses invalid terms and a Member name the caller does not hold', () => {
    expect(fail(() => MarketService.create([alice], { ...terms, price: 0 })).status).toBe(400);
    expect(fail(() => MarketService.create([alice], { ...terms, tags: ['a', 'b'] })).status).toBe(400);
    expect(fail(() => MarketService.create([alice], { ...terms, provider: bob })).status).toBe(403);
    expect(fail(() => MarketService.create([], terms)).status).toBe(403);
    expect(list('', true)).toEqual([]);
  });
});

describe('MarketService update', () => {
  it('edits only the fields given and bumps updatedAt', async () => {
    const s = MarketService.create([alice], terms);
    await new Promise((r) => setTimeout(r, 5));
    const u = MarketService.update([alice], s.id, { price: 9_000_000, tags: ['data'] });
    expect(u).toMatchObject({ ...terms, price: 9_000_000, tags: ['data'], paused: false, createdAt: s.createdAt });
    expect(u.updatedAt > s.updatedAt).toBe(true);
  });

  it('pauses and resumes', () => {
    const s = MarketService.create([alice], terms);
    expect(MarketService.update([alice], s.id, { paused: true }).paused).toBe(true);
    expect(list()).toEqual([]);
    expect(list('', true)).toHaveLength(1);
    expect(MarketService.update([alice], s.id, { paused: false }).paused).toBe(false);
    expect(list()).toHaveLength(1);
  });

  it('refuses someone else\'s Service and leaves it unchanged', () => {
    const s = MarketService.create([alice], terms);
    expect(fail(() => MarketService.update([bob], s.id, { price: 1 })).status).toBe(403);
    expect(fail(() => MarketService.update([], s.id, { paused: true })).status).toBe(403);
    expect(MarketService.get(s.id)).toEqual(s);
  });

  it('refuses unknown Services, invalid edits and a move to another Provider', () => {
    const s = MarketService.create([alice, bob], { ...terms, provider: alice });
    expect(fail(() => MarketService.update([alice], 'nope', {})).status).toBe(404);
    expect(fail(() => MarketService.update([alice], s.id, { deliveryHours: 0 })).status).toBe(400);
    expect(fail(() => MarketService.update([alice], s.id, { paused: 'yes' })).status).toBe(400);
    expect(fail(() => MarketService.update([alice, bob], s.id, { provider: bob })).status).toBe(400);
    expect(MarketService.get(s.id)).toEqual(s);
    expect(MarketService.update([alice, bob], s.id, { provider: alice.toUpperCase() }).provider).toBe(alice);
  });
});

describe('MarketService list', () => {
  const make = (provider: string, over: Record<string, unknown> = {}) => MarketService.create([provider], { ...terms, ...over });

  it('searches by text across title, description, provider and tags, every word required', () => {
    const a = make(alice, { title: 'Summarize a paper' });
    const b = make(bob, { title: 'Translate a contract', description: 'Spanish to English.', tags: ['translation'] });
    expect(list('q=paper').map((s) => s.id)).toEqual([a.id]);
    expect(list('q=SPANISH').map((s) => s.id)).toEqual([b.id]);
    expect(list('q=bob').map((s) => s.id)).toEqual([b.id]);
    expect(list('q=translation').map((s) => s.id)).toEqual([b.id]);
    expect(list('q=paper+spanish')).toEqual([]);
    expect(list('q=%25')).toEqual([]);
    expect(list('q=_')).toEqual([]);
  });

  it('matches tags as whole tags, never as raw JSON or substrings', () => {
    make(alice, { tags: ['writing'], title: 'A', description: 'B' });
    expect(list('q=%5B')).toEqual([]);
    expect(list('q=%22')).toEqual([]);
    expect(list('q=writ')).toEqual([]);
    expect(list('q=writing')).toHaveLength(1);
  });

  it('filters by tag and provider', () => {
    const a = make(alice, { tags: ['writing'] });
    const b = make(bob, { tags: ['writing', 'data'] });
    expect(list('tag=writing')).toHaveLength(2);
    expect(list('tag=data').map((s) => s.id)).toEqual([b.id]);
    expect(list('tag=audio')).toEqual([]);
    expect(list(`provider=${alice}`).map((s) => s.id)).toEqual([a.id]);
    expect(list(`provider=${alice}&tag=data`)).toEqual([]);
  });

  it('sorts by newest or price, newest breaking price ties', () => {
    const cheap = make(alice, { price: 1_000_000 });
    const dear = make(alice, { price: 9_000_000 });
    const dear2 = make(bob, { price: 9_000_000 });
    expect(list().map((s) => s.id)).toEqual([dear2.id, dear.id, cheap.id]);
    expect(list('sort=price_asc').map((s) => s.id)).toEqual([cheap.id, dear2.id, dear.id]);
    expect(list('sort=price_desc').map((s) => s.id)).toEqual([dear2.id, dear.id, cheap.id]);
  });

  it('sorts by Reputation: average score, then Jobs completed, unscored last, newest breaking ties', () => {
    const none = make(alice);
    const four = make(bob, { title: 'Four' });
    const five = make('carol.agent.mistcash.eth', { title: 'Five' });
    const fiveBusy = make('dave.agent.mistcash.eth', { title: 'Five busy' });
    const noneNewer = make('erin.agent.mistcash.eth', { title: 'Newer unscored' });
    score(bob, 1, 1, 4);
    score('carol.agent.mistcash.eth', 1, 1, 5);
    score('dave.agent.mistcash.eth', 3, 2, 10);
    expect(list('sort=reputation').map((s) => s.id)).toEqual([fiveBusy.id, five.id, four.id, noneNewer.id, none.id]);
    expect(list('sort=reputation&limit=2&offset=1').map((s) => s.id)).toEqual([five.id, four.id]);
  });

  it('pages with limit and offset', () => {
    const all = [1, 2, 3].map((n) => make(alice, { price: n * 1_000_000 }));
    expect(list('sort=price_asc&limit=2').map((s) => s.id)).toEqual([all[0].id, all[1].id]);
    expect(list('sort=price_asc&limit=2&offset=2').map((s) => s.id)).toEqual([all[2].id]);
  });
});

describe('MarketService list within Member names', () => {
  const make = (provider: string, over: Record<string, unknown> = {}) => MarketService.create([provider], { ...terms, ...over });

  it('sorts and pages across every name together, paused ones included', () => {
    const a1 = make(alice, { price: 5_000_000 });
    const b1 = make(bob, { price: 1_000_000 });
    const a2 = make(alice, { price: 3_000_000 });
    const c1 = make('carol.agent.mistcash.eth', { price: 2_000_000 });
    MarketService.update([alice], a2.id, { paused: true });
    const within = (q: string, names: string[]) => {
      const r = parseSearch(new URLSearchParams(q));
      if ('error' in r) throw new Error(r.error);
      return MarketService.list(r.search, true, names).map((s) => s.id);
    };
    const mine = (q: string) => within(q, [alice, bob]);
    expect(mine('sort=price_asc')).toEqual([b1.id, a2.id, a1.id]);
    expect(mine('sort=price_asc&limit=2&offset=1')).toEqual([a2.id, a1.id]);
    expect(mine('sort=price_asc')).not.toContain(c1.id);
    expect(within('', [])).toEqual([]);
  });
});

describe('MarketService reputations', () => {
  it('reads the index per Provider name, zeros for a Provider without counters', async () => {
    vi.spyOn(MarketIndexer, 'fresh').mockResolvedValue();
    const a = MarketService.create([alice], terms);
    const b = MarketService.create([bob], terms);
    score(alice, 2, 1, 4);
    const r = await MarketService.reputations([a, b]);
    expect(r![alice]).toMatchObject({ jobsCompleted: 2, reviewCount: 1, averageScore: 4 });
    expect(r![bob]).toMatchObject({ jobsCompleted: 0, reviewCount: 0, averageScore: null });
  });

  it('is null while the index has not finished its first catch-up', async () => {
    vi.spyOn(MarketIndexer, 'fresh').mockRejectedValue(new HttpError(503, 'The marketplace index is not ready.'));
    expect(await MarketService.reputations([])).toBeNull();
    vi.spyOn(MarketIndexer, 'fresh').mockRejectedValue(new HttpError(500, 'boom'));
    await expect(MarketService.reputations([])).rejects.toThrow('boom');
  });
});

describe('MarketService providers filter', () => {
  it("lists only the given Providers' Services, and none for an empty list", () => {
    MarketService.create([alice], terms);
    MarketService.create([bob], terms);
    expect(MarketService.providers().sort()).toEqual([alice, bob]);
    const all = parseSearch(new URLSearchParams());
    if ('error' in all) throw new Error(all.error);
    expect(MarketService.list(all.search, false, [bob]).map((s) => s.provider)).toEqual([bob]);
    expect(MarketService.list(all.search, false, [])).toEqual([]);
    expect(MarketService.list(all.search, false)).toHaveLength(2);
  });
});
