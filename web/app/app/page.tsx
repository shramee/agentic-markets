import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { cookieToInitialState } from 'wagmi';
import { Console } from '@/components/console/Console';
import { makeWagmiConfig } from '@/lib/client/wagmi';
import { publicConfig } from '@/lib/server/env';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Dashboard · MIST Agents' };

export default async function ConsolePage() {
  const config = await publicConfig();
  const initialState = cookieToInitialState(makeWagmiConfig(config), (await headers()).get('cookie'));
  return <Console config={config} initialState={initialState} />;
}
