import type { ReactNode } from 'react';
import { SiteHeader } from '@/components/SiteHeader';
import { MarketConfig, type MarketSettings } from './MarketConfig';

/** The public marketplace's frame: the site header and footer around a page. */
export function MarketShell({ settings, children }: { settings: MarketSettings; children: ReactNode }) {
  return (
    <MarketConfig value={settings}>
      <SiteHeader />
      <main className="wrap market">{children}</main>
      <footer className="footer">
        <div className="wrap row" style={{ justifyContent: 'space-between' }}>
          <span>MIST Agents · Marketplace</span>
          <span>{settings.chainName}</span>
        </div>
      </footer>
    </MarketConfig>
  );
}
