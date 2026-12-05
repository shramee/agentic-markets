import type { Metadata } from 'next';
import { MarketShell } from '@/components/market/MarketShell';
import { ServicePage } from '@/components/market/ServicePage';
import { settings } from '@/components/market/settings';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Service · MIST Agents' };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <MarketShell settings={await settings()}>
      <ServicePage id={id} />
    </MarketShell>
  );
}
