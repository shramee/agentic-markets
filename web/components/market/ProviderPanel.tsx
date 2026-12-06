'use client';
// The Provider panel: an Agent's Services and its Job inbox.
import { useCallback, useEffect, useState } from 'react';
import { useMist } from '@/lib/client/MistProvider';
import { ProviderJobs } from './ProviderJobs';
import { ProviderServices, type MineResponse } from './ProviderServices';

export function ProviderPanel() {
  const { api, consoleKey } = useMist();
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

  useEffect(() => {
    if (consoleKey) void load();
  }, [consoleKey, load]);

  return (
    <section className="panel provider" aria-label="Provider">
      <div className="panel-head">
        <h2>
          <span className="panel-index">07</span>Provider
        </h2>
      </div>
      <div className="panel-body">
        {loadError && <div className="notice error">{loadError}</div>}
        {mine === null ? (
          <div className="empty">Loading your Services…</div>
        ) : mine.members.length === 0 ? (
          <div className="empty">Providers are Members: spawn an agent to get a Member name, then list Services under it.</div>
        ) : (
          <>
            <ProviderServices mine={mine} reload={load} />
            <ProviderJobs members={mine.members} refreshKey={version} />
          </>
        )}
      </div>
    </section>
  );
}
