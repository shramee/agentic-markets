'use client';
import { useCallback, useEffect, useState } from 'react';
import type { Hex } from 'viem';
import { useMist } from '@/lib/client/MistProvider';
import type { TxLog } from './AgentLog';

/** An agent wallet as `GET /api/agents` lists it, with live balances, spend usage and recent activity. */
export interface Agent {
  id: string;
  name: string;
  ensSubname: string | null;
  device: string | null;
  path: string | null;
  address: Hex;
  maxPerTx: number;
  dailyLimit: number;
  spentToday: number;
  remainingDailyLimit: number;
  balanceUsdc: string;
  balanceNative: string;
  shieldedUsdc: string;
  logs: TxLog[];
}

/**
 * The owner's agent wallets, read from `GET /api/agents` once the dashboard is
 * unlocked, after every task and every 15 s while idle (agent wallets spend on
 * their own over MCP). `load` reads them again now.
 */
export function useAgents() {
  const { api, consoleKey, task } = useMist();
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setAgents((await api<{ agents: Agent[] }>('/api/agents')).agents);
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [api]);

  useEffect(() => {
    if (consoleKey && !task) void load();
  }, [consoleKey, task, load]);

  useEffect(() => {
    if (task) return;
    const timer = setInterval(() => void load(), 15_000);
    return () => clearInterval(timer);
  }, [load, task]);

  return { agents, loadError, load };
}
