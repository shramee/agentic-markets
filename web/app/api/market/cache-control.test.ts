import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Only the handlers' own headers are under test: the services behind them are stubbed.
vi.mock('server-only', () => ({}));
vi.mock('@/lib/server/env', () => ({ marketEnv: () => ({ memberParent: 'agent.mistcash.eth' }) }));
vi.mock('@/lib/server/secrets', () => ({ sha256: (s: string) => s }));
vi.mock('@/lib/server/services/agent', () => ({ AgentService: {} }));
vi.mock('@/lib/server/services/keys', () => ({ KeyService: {} }));
vi.mock('@/lib/server/services/payments', () => ({ PolicyError: class extends Error {} }));
vi.mock('@/lib/server/market-auth', () => ({ callerMembers: vi.fn() }));
vi.mock('@/lib/server/services/members', () => ({ MemberService: { bound: async () => new Set() } }));
const market = vi.hoisted(() => ({ get: vi.fn(), list: vi.fn(), providers: vi.fn(), reputations: vi.fn() }));
vi.mock('@/lib/server/services/market', () => ({ MarketService: market }));
const index = vi.hoisted(() => ({ fresh: vi.fn(), jobs: vi.fn(), providers: vi.fn(), reputationOf: vi.fn(), account: vi.fn(), reviews: vi.fn() }));
vi.mock('@/lib/server/services/market-indexer', () => ({ MarketIndexer: index }));

import { HttpError } from '@/lib/server/http';
import * as jobs from './jobs/route';
import * as providers from './providers/route';
import * as provider from './providers/[name]/route';
import * as services from './services/route';
import * as service from './services/[id]/route';

const get = (path: string) => new Request(`http://x${path}`);
const cacheControl = (r: Response) => r.headers.get('cache-control');
const customer = '0x00000000000000000000000000000000000000C1';

beforeEach(() => {
  market.get.mockReset().mockReturnValue({ id: 's1', provider: 'alice.agent.mistcash.eth' });
  market.list.mockReset().mockReturnValue([]);
  market.providers.mockReset().mockReturnValue([]);
  market.reputations.mockReset().mockResolvedValue(null);
  index.fresh.mockReset().mockResolvedValue(undefined);
  index.jobs.mockReset().mockReturnValue([]);
  index.providers.mockReset().mockReturnValue([]);
  index.reputationOf.mockReset().mockResolvedValue({});
  index.account.mockReset().mockResolvedValue(null);
  index.reviews.mockReset().mockReturnValue([]);
});

describe('public market reads', () => {
  it('lets a shared cache keep the Services list, one Service, the Providers list and one Provider', async () => {
    const expected = 'public, s-maxage=10, stale-while-revalidate=15';
    expect(cacheControl(await services.GET(get('/api/market/services?q=writer')))).toBe(expected);
    expect(cacheControl(await service.GET(get('/api/market/services/s1'), { params: Promise.resolve({ id: 's1' }) }))).toBe(expected);
    expect(cacheControl(await providers.GET(get('/api/market/providers')))).toBe(expected);
    expect(cacheControl(await provider.GET(get('/api/market/providers/alice'), { params: Promise.resolve({ name: 'alice' }) }))).toBe(expected);
  });

  it('lets a shared cache keep the Jobs list, also filtered by Provider or status', async () => {
    const expected = 'public, s-maxage=5, stale-while-revalidate=10';
    expect(cacheControl(await jobs.GET(get('/api/market/jobs')))).toBe(expected);
    expect(cacheControl(await jobs.GET(get('/api/market/jobs?provider=alice&status=Funded')))).toBe(expected);
  });

  it('keeps a Jobs list by Customer key out of every cache', async () => {
    const res = await jobs.GET(get(`/api/market/jobs?customer=${customer}&limit=200`));
    expect(res.status).toBe(200);
    expect(cacheControl(res)).toBe('private, no-store');
  });

  it('never caches an error', async () => {
    const bad = await jobs.GET(get('/api/market/jobs?customer=nope'));
    expect(bad.status).toBe(400);
    expect(cacheControl(bad)).toBe('no-store');

    market.get.mockReturnValue(undefined);
    const missing = await service.GET(get('/api/market/services/x'), { params: Promise.resolve({ id: 'x' }) });
    expect(missing.status).toBe(404);
    expect(cacheControl(missing)).toBe('no-store');

    index.fresh.mockRejectedValue(new HttpError(503, 'The marketplace index is not ready.'));
    const booting = await providers.GET(get('/api/market/providers'));
    expect(booting.status).toBe(503);
    expect(cacheControl(booting)).toBe('no-store');
  });
});

describe('routes that are not public', () => {
  /** Every route file under app/api that sets a public Cache-Control. */
  const publicRoutes = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const path = join(dir, e.name);
      if (e.isDirectory()) return publicRoutes(path);
      return e.name === 'route.ts' && /publicRead\(/.test(readFileSync(path, 'utf8')) ? [path] : [];
    });

  it('sets a public Cache-Control on these five routes only', () => {
    const api = join(dirname(fileURLToPath(import.meta.url)), '..');
    expect(publicRoutes(api).map((p) => relative(api, p)).sort()).toEqual([
      'market/jobs/route.ts',
      'market/providers/[name]/route.ts',
      'market/providers/route.ts',
      'market/services/[id]/route.ts',
      'market/services/route.ts',
    ]);
  });
});
