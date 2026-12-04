import type { Metadata } from 'next';
import { Console } from '@/components/console/Console';
import { publicConfig } from '@/lib/server/env';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Console · MIST Agents' };

export default async function ConsolePage() {
  return <Console config={await publicConfig()} />;
}
