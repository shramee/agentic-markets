import type { Metadata } from 'next';
import { MarketShell } from '@/components/market/MarketShell';
import { ProviderPage } from '@/components/market/ProviderPage';
import { settings } from '@/components/market/settings';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Provider · MIST Agents' };

export default async function Page({ params }: { params: Promise<{ name: string }> }) {
  const name = decodeURIComponent((await params).name).toLowerCase();
  return (
    <MarketShell settings={await settings()}>
      <ProviderPage name={name} />
    </MarketShell>
  );
}
