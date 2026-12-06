import type { Metadata } from 'next';
import { SiteHeader } from '@/components/SiteHeader';
import { Committee } from '@/components/market/Committee';
import { publicConfig } from '@/lib/server/env';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Committee · MIST Agents' };

export default async function CommitteePage() {
  const config = await publicConfig();
  return (
    <>
      <SiteHeader />
      <main className="wrap console">
        <Committee config={config} />
      </main>
    </>
  );
}
