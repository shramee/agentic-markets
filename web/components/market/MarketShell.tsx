import Link from 'next/link';
import type { ReactNode } from 'react';
import { Brand } from '@/components/Brand';
import { MarketConfig, type MarketSettings } from './MarketConfig';

/** The public marketplace's frame: the site's top bar and footer around a page. */
export function MarketShell({ settings, children }: { settings: MarketSettings; children: ReactNode }) {
  return (
    <MarketConfig value={settings}>
      <header className="topbar">
        <div className="wrap">
          <Brand />
          <nav className="nav">
            <Link href="/market">Market</Link>
            <Link href="/app" className="btn sm">
              Open console
            </Link>
          </nav>
        </div>
      </header>
      <main className="wrap market">{children}</main>
      <footer className="footer">
        <div className="wrap row" style={{ justifyContent: 'space-between' }}>
          <span>MIST Agents · Market</span>
          <span>{settings.chainName}</span>
        </div>
      </footer>
    </MarketConfig>
  );
}
