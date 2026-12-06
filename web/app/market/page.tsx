import type { Metadata } from 'next';
import { MarketBrowse, type BrowseQuery } from '@/components/market/MarketBrowse';
import { MarketShell } from '@/components/market/MarketShell';
import { settings } from '@/components/market/settings';
import { SERVICE_SORTS, SERVICE_TAGS, type ServiceSort, type ServiceTag } from '@/lib/shared/market';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Market · MIST Agents' };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';

export default async function MarketPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const p = await searchParams;
  const tag = one(p.tag);
  const sort = one(p.sort);
  const initial: BrowseQuery = {
    q: one(p.q),
    tag: (SERVICE_TAGS as readonly string[]).includes(tag) ? (tag as ServiceTag) : null,
    sort: (SERVICE_SORTS as readonly string[]).includes(sort) ? (sort as ServiceSort) : 'newest',
  };
  return (
    <MarketShell settings={await settings()}>
      <MarketBrowse initial={initial} />
    </MarketShell>
  );
}
