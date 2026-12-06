'use client';
import { useEffect, useState } from 'react';
import { MarketApiError, getJson } from '@/lib/client/market';

const RETRY_MS = 3000;

export interface MarketRead<T> {
  /** The last answer for `path`; null until the first. */
  data: T | null;
  loading: boolean;
  error: string | null;
  /** The index has not finished its first catch-up (503); the read repeats until it has. */
  catchingUp: boolean;
}

/** Reads `path` from the marketplace API, again whenever it changes. A 503 retries every few seconds. */
export function useMarketRead<T>(path: string): MarketRead<T> {
  const [state, setState] = useState<MarketRead<T>>({ data: null, loading: true, error: null, catchingUp: false });

  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      getJson<T>(path, abort.signal)
        .then((data) => setState({ data, loading: false, error: null, catchingUp: false }))
        .catch((e: Error) => {
          if (abort.signal.aborted) return;
          if (e instanceof MarketApiError && e.status === 503) {
            setState((s) => ({ ...s, loading: true, error: null, catchingUp: true }));
            timer = setTimeout(run, RETRY_MS);
          } else setState((s) => ({ ...s, loading: false, error: e.message, catchingUp: false }));
        });
    };
    setState((s) => ({ ...s, loading: true, error: null, catchingUp: false }));
    run();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [path]);

  return state;
}
