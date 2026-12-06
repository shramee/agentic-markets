import { redirect } from 'next/navigation';
import { homeHref } from '@/lib/shared/market';

export const dynamic = 'force-dynamic';

/** The marketplace is the home page: `/market` goes to `/` with its query. */
export default async function MarketPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(homeHref(await searchParams));
}
