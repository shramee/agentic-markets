import type { Metadata } from 'next';
import { Brand } from '@/components/Brand';
import { Committee } from '@/components/market/Committee';
import { publicConfig } from '@/lib/server/env';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Committee · MIST Agents' };

export default async function CommitteePage() {
  const config = await publicConfig();
  return (
    <>
      <header className="topbar">
        <div className="wrap">
          <Brand />
          <span className="faint" style={{ fontSize: 13 }}>
            Committee
          </span>
        </div>
      </header>
      <main className="wrap console">
        <Committee config={config} />
      </main>
    </>
  );
}
