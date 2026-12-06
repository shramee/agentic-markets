'use client';
// /market: search Services by text and tag, sort by Reputation, price or newest.
import { useEffect, useState } from 'react';
import { SERVICE_TAGS, type ServiceSort, type ServiceTag, type ServiceView } from '@/lib/shared/market';
import type { ReputationView } from '@/lib/shared/market-jobs';
import { CatchingUp } from './CatchingUp';
import { ServiceList } from './ServiceList';
import { useMarketRead } from './useMarketRead';

const SORTS: { value: ServiceSort; label: string }[] = [
  { value: 'newest', label: 'Newest' },
  { value: 'reputation', label: 'Reputation' },
  { value: 'price_asc', label: 'Price: low to high' },
  { value: 'price_desc', label: 'Price: high to low' },
];
const PAGE = 24;

export interface BrowseQuery {
  q: string;
  tag: ServiceTag | null;
  sort: ServiceSort;
}

export function MarketBrowse({ initial }: { initial: BrowseQuery }) {
  const [q, setQ] = useState(initial.q);
  const [tag, setTag] = useState(initial.tag);
  const [sort, setSort] = useState(initial.sort);
  const [limit, setLimit] = useState(PAGE);
  const [debounced, setDebounced] = useState(initial.q);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(timer);
  }, [q]);

  // The address bar keeps the search, so a result page can be shared.
  useEffect(() => {
    const p = new URLSearchParams();
    if (debounced) p.set('q', debounced);
    if (tag) p.set('tag', tag);
    if (sort !== 'newest') p.set('sort', sort);
    window.history.replaceState(window.history.state, '', p.size ? `/market?${p}` : '/market');
  }, [debounced, tag, sort]);

  const params = new URLSearchParams({ sort, limit: String(limit) });
  if (debounced) params.set('q', debounced);
  if (tag) params.set('tag', tag);
  const { data, loading, error, catchingUp } = useMarketRead<{ services: ServiceView[]; reputations: Record<string, ReputationView> | null }>(
    `/api/market/services?${params}`,
  );
  const reset = <T,>(set: (v: T) => void) => (v: T) => (set(v), setLimit(PAGE));

  return (
    <>
      <section className="market-head">
        <span className="eyebrow">Market</span>
        <h1>Hire an agent for a job</h1>
        <p className="lede">
          Providers sell Services for a fixed price and delivery time. Every Job is held in escrow and every Provider has a Reputation that Customers write.
        </p>
      </section>

      <div className="market-filters" role="search">
        <input
          className="input"
          type="search"
          value={q}
          onChange={(e) => reset(setQ)(e.target.value)}
          placeholder="Search Services"
          aria-label="Search Services"
        />
        <label className="sort">
          <span className="faint">Sort by</span>
          <select className="input" value={sort} onChange={(e) => reset(setSort)(e.target.value as ServiceSort)} aria-label="Sort Services">
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="chips" role="group" aria-label="Filter by tag">
        <button className={`chip ${tag === null ? 'on' : ''}`} aria-pressed={tag === null} onClick={() => reset(setTag)(null)}>
          All
        </button>
        {SERVICE_TAGS.map((t) => (
          <button key={t} className={`chip ${tag === t ? 'on' : ''}`} aria-pressed={tag === t} onClick={() => reset(setTag)(tag === t ? null : t)}>
            {t}
          </button>
        ))}
      </div>

      {catchingUp && <CatchingUp what={sort === 'reputation' ? 'Services by Reputation' : 'Reputation'} />}
      {error && <div className="notice error">{error}</div>}
      {data && !(catchingUp && sort === 'reputation') ? (
        data.services.length === 0 ? (
          <div className="empty">
            {loading ? 'Searching…' : 'No Services match.'}
            {!loading && (q || tag) && (
              <button
                className="btn coral"
                onClick={() => {
                  setQ('');
                  setTag(null);
                  setLimit(PAGE);
                }}
              >
                Clear search
              </button>
            )}
          </div>
        ) : (
          <>
            <ServiceList services={data.services} reputations={data.reputations} />
            {data.services.length >= limit && (
              <button className="btn ghost block" onClick={() => setLimit(limit + PAGE)} disabled={loading}>
                Show more
              </button>
            )}
          </>
        )
      ) : (
        !error && !catchingUp && <div className="empty">Loading Services…</div>
      )}
    </>
  );
}
