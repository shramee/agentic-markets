'use client';
// What the public marketplace pages need from the deployment: the token's
// formatting and where the explorer is.
import { createContext, useContext, type ReactNode } from 'react';
import { addressUrl, formatToken, txUrl, type PublicConfig } from '@/lib/shared/config';

export type MarketSettings = Pick<PublicConfig, 'token' | 'explorerUrl' | 'chainName' | 'market'>;

const Context = createContext<MarketSettings | null>(null);

export function MarketConfig({ value, children }: { value: MarketSettings; children: ReactNode }) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useMarketConfig() {
  const c = useContext(Context);
  if (!c) throw new Error('useMarketConfig needs MarketConfig.');
  return {
    market: c.market,
    /** "12.50 USDC" from base units. */
    price: (units: number | string | bigint) => `${formatToken(units, c.token.decimals)} ${c.token.symbol}`,
    tx: (hash: string) => txUrl(c, hash),
    address: (a: string) => addressUrl(c, a),
  };
}
