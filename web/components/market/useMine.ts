'use client';
import { useCallback, useEffect, useState } from 'react';
import { useMist } from '@/lib/client/MistProvider';
import type { MineResponse } from './ProviderServices';

/**
 * The owner's Member names (their own and their agent wallets') and the Services
 * listed under them, read from `GET /api/market/services/mine`. `version` counts
 * each read, for children that refresh with it.
 */
export function useMine() {
  const { api, consoleKey, memberName } = useMist();
  const [mine, setMine] = useState<MineResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => {
    try {
      setMine(await api<MineResponse>('/api/market/services/mine'));
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
    setVersion((v) => v + 1);
  }, [api]);

  // A Member name claimed from the dashboard adds a name to work under.
  useEffect(() => {
    if (consoleKey) void load();
  }, [consoleKey, memberName, load]);

  return { mine, loadError, load, version, bump: () => setVersion((v) => v + 1) };
}
