import 'server-only';
import { publicConfig } from '@/lib/server/env';
import type { MarketSettings } from './MarketConfig';

/** The deployment facts the public marketplace pages show. */
export async function settings(): Promise<MarketSettings> {
  const { token, explorerUrl, chainName, market } = await publicConfig();
  return { token, explorerUrl, chainName, market };
}
