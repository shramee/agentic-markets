import 'server-only';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { env } from './env';

export type TxType = 'fund' | 'x402' | 'private_pay' | 'transfer';

export interface AgentRow {
  id: string;
  owner_hash: string;
  ens_subname: string;
  address: string;
  encrypted_private_key: string;
  api_key_hash: string;
  /** USDC base units (6 decimals). */
  max_per_tx: number;
  daily_limit: number;
  spent_today: number;
  last_reset_at: string;
  /** The agent's own shielded notes and reserve key exchange, as MistClient JSON. */
  mist_wallet: string;
  created_at: string;
}

export interface TxLogRow {
  id: number;
  agent_id: string;
  type: TxType;
  to_target: string;
  amount: number;
  tx_hash: string;
  created_at: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL,
  ens_subname TEXT NOT NULL UNIQUE,
  address TEXT NOT NULL,
  encrypted_private_key TEXT NOT NULL,
  api_key_hash TEXT NOT NULL UNIQUE,
  max_per_tx INTEGER NOT NULL,
  daily_limit INTEGER NOT NULL,
  spent_today INTEGER NOT NULL DEFAULT 0,
  last_reset_at TEXT NOT NULL,
  mist_wallet TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS agents_owner ON agents(owner_hash);
CREATE TABLE IF NOT EXISTS tx_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL REFERENCES agents(id),
  type TEXT NOT NULL,
  to_target TEXT NOT NULL,
  amount INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tx_logs_agent ON tx_logs(agent_id, created_at);
CREATE TABLE IF NOT EXISTS inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ens_name TEXT NOT NULL,
  envelope TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS inbox_name ON inbox(ens_name, id);
CREATE TABLE IF NOT EXISTS x402_payments (
  tx_hash TEXT PRIMARY KEY,
  resource TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

const g = globalThis as { __agentsDb?: DatabaseSync };

export function db(): DatabaseSync {
  if (g.__agentsDb) return g.__agentsDb;
  const file = env().databasePath;
  mkdirSync(path.dirname(file), { recursive: true });
  const d = new DatabaseSync(file);
  d.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  d.exec(SCHEMA);
  return (g.__agentsDb = d);
}

export const now = () => new Date().toISOString();
