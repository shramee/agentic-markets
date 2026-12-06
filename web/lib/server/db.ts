import 'server-only';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { env } from './env';

export type TxType = 'fund' | 'x402' | 'private_pay' | 'transfer' | 'withdraw' | 'hire';

export interface AgentRow {
  id: string;
  owner_hash: string;
  /** Unique per owner: 3–32 of a-z, 0-9 and inner hyphens. */
  name: string;
  /** `<name>.<parent>` when ENS is on, else null. */
  ens_subname: string | null;
  /** The MCP host's device name and agent path this agent serves (null for an unbound agent). */
  device: string | null;
  path: string | null;
  address: string;
  encrypted_private_key: string;
  /** Token base units, at the token's on-chain decimals. */
  max_per_tx: number;
  daily_limit: number;
  spent_today: number;
  last_reset_at: string;
  /** The agent's own shielded notes and reserve key exchange, as MistClient JSON. */
  mist_wallet: string;
  created_at: string;
}

export interface ApiKeyRow {
  id: string;
  owner_hash: string;
  label: string;
  key_hash: string;
  created_at: string;
  last_used_at: string | null;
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

export interface MemberNameRow {
  /** The human's Member name, lowercase. */
  name: string;
  /** The console owner who claimed it. One name per owner. */
  owner_hash: string;
  /** The Member key address the name resolves to, checksummed. */
  member_address: string;
  created_at: string;
}

export interface ServiceRow {
  id: string;
  /** The Provider's Member name, lowercase. */
  provider: string;
  title: string;
  description: string;
  /** Token base units. */
  price: number;
  delivery_hours: number;
  brief_instructions: string;
  /** JSON array of tags. */
  tags: string;
  paused: number;
  created_at: string;
  updated_at: string;
}

export interface JobDocumentRow {
  /** The document hash the Escrow records, lowercase hex. */
  hash: string;
  kind: string;
  /** Decimal Job id; '0' for a brief. */
  job_id: string;
  /** Checksummed acting addresses the document names. */
  customer: string;
  provider: string;
  /** Each party's X-Wing inbox public key, hex. */
  customer_inbox: string;
  provider_inbox: string;
  /** JSON envelopes sealed to each party. */
  customer_envelope: string;
  provider_envelope: string;
  /** The author's signature over the store message. */
  signature: string;
  /** JSON opening a party revealed to the Committee, or null. */
  revealed: string | null;
  revealed_at: string | null;
  created_at: string;
}

/** A Job rebuilt from the Escrow's events. Times are unix seconds, amounts token base units as text; null until the event that sets them. */
export interface MarketJobRow {
  id: number;
  status: string;
  /** Namehash of the Provider's Member name, lowercase hex. */
  provider_name: string;
  provider: string;
  /** Lowercase, so a Customer key matches in any case. */
  customer: string;
  price: string;
  delivery_time: number;
  brief_hash: string;
  funded_at: number;
  deliver_by: number | null;
  delivered_at: number | null;
  delivery_hash: string | null;
  revised: number;
  revision_hash: string | null;
  disputed_at: number | null;
  respond_by: number | null;
  dispute_hash: string | null;
  response_hash: string | null;
  customer_bps: number | null;
  ruling_reason: string | null;
  closed_at: number | null;
  paid_to_provider: string | null;
  platform_fee: string | null;
  refunded: string | null;
  score: number | null;
  review_note: string | null;
  reviewed_at: number | null;
  review_tx: string | null;
  fund_tx: string;
}

/** A copy of the Escrow's `reputationOf` for one Provider; `stale` until it is read after the latest event that changes it. */
export interface MarketReputationRow {
  namehash: string;
  jobs_completed: number;
  review_count: number;
  score_sum: number;
  disputes_lost: number;
  stale: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  ens_subname TEXT UNIQUE,
  device TEXT,
  path TEXT,
  address TEXT NOT NULL,
  encrypted_private_key TEXT NOT NULL,
  max_per_tx INTEGER NOT NULL,
  daily_limit INTEGER NOT NULL,
  spent_today INTEGER NOT NULL DEFAULT 0,
  last_reset_at TEXT NOT NULL,
  mist_wallet TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE (owner_hash, name),
  UNIQUE (owner_hash, device, path)
);
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL,
  label TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS api_keys_owner ON api_keys(owner_hash);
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
CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  price INTEGER NOT NULL,
  delivery_hours INTEGER NOT NULL,
  brief_instructions TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  paused INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS services_provider ON services(provider, created_at);
CREATE INDEX IF NOT EXISTS services_listing ON services(paused, created_at);
CREATE TABLE IF NOT EXISTS job_documents (
  hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  job_id TEXT NOT NULL,
  customer TEXT NOT NULL,
  provider TEXT NOT NULL,
  customer_inbox TEXT NOT NULL,
  provider_inbox TEXT NOT NULL,
  customer_envelope TEXT NOT NULL,
  provider_envelope TEXT NOT NULL,
  signature TEXT NOT NULL,
  revealed TEXT,
  revealed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS job_documents_job ON job_documents(job_id, created_at);
CREATE TABLE IF NOT EXISTS member_names (
  name TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL UNIQUE,
  member_address TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS market_jobs (
  id INTEGER PRIMARY KEY,
  status TEXT NOT NULL,
  provider_name TEXT NOT NULL,
  provider TEXT NOT NULL,
  customer TEXT NOT NULL,
  price TEXT NOT NULL,
  delivery_time INTEGER NOT NULL,
  brief_hash TEXT NOT NULL,
  funded_at INTEGER NOT NULL,
  deliver_by INTEGER,
  delivered_at INTEGER,
  delivery_hash TEXT,
  revised INTEGER NOT NULL DEFAULT 0,
  revision_hash TEXT,
  disputed_at INTEGER,
  respond_by INTEGER,
  dispute_hash TEXT,
  response_hash TEXT,
  customer_bps INTEGER,
  ruling_reason TEXT,
  closed_at INTEGER,
  paid_to_provider TEXT,
  platform_fee TEXT,
  refunded TEXT,
  score INTEGER,
  review_note TEXT,
  reviewed_at INTEGER,
  review_tx TEXT,
  fund_tx TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS market_jobs_provider ON market_jobs(provider_name, id);
CREATE INDEX IF NOT EXISTS market_jobs_customer ON market_jobs(customer, id);
CREATE INDEX IF NOT EXISTS market_jobs_status ON market_jobs(status, id);
CREATE TABLE IF NOT EXISTS market_reputation (
  namehash TEXT PRIMARY KEY,
  jobs_completed INTEGER NOT NULL DEFAULT 0,
  review_count INTEGER NOT NULL DEFAULT 0,
  score_sum INTEGER NOT NULL DEFAULT 0,
  disputes_lost INTEGER NOT NULL DEFAULT 0,
  stale INTEGER NOT NULL DEFAULT 1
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
  migrate(d);
  return (g.__agentsDb = d);
}

/**
 * Schema versions, kept in `PRAGMA user_version`. A database from before
 * versioning (agents keyed by ENS name) reads as 1. A table rebuild creates
 * the new table, copies, drops the old one and renames, so other tables'
 * foreign keys keep pointing at `agents`.
 */
const MIGRATIONS: Record<number, (d: DatabaseSync) => void> = {
  // Agents get a name of their own; their ENS subname becomes optional.
  2: (d) => {
    d.exec(`
      CREATE TABLE agents_new (
        id TEXT PRIMARY KEY,
        owner_hash TEXT NOT NULL,
        name TEXT NOT NULL,
        ens_subname TEXT UNIQUE,
        address TEXT NOT NULL,
        encrypted_private_key TEXT NOT NULL,
        api_key_hash TEXT NOT NULL UNIQUE,
        max_per_tx INTEGER NOT NULL,
        daily_limit INTEGER NOT NULL,
        spent_today INTEGER NOT NULL DEFAULT 0,
        last_reset_at TEXT NOT NULL,
        mist_wallet TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        UNIQUE (owner_hash, name)
      );
      INSERT INTO agents_new (id, owner_hash, name, ens_subname, address, encrypted_private_key, api_key_hash,
        max_per_tx, daily_limit, spent_today, last_reset_at, mist_wallet, created_at)
      SELECT id, owner_hash, substr(ens_subname, 1, instr(ens_subname, '.') - 1), ens_subname, address,
        encrypted_private_key, api_key_hash, max_per_tx, daily_limit, spent_today, last_reset_at, mist_wallet, created_at
      FROM agents;
      DROP TABLE agents;
      ALTER TABLE agents_new RENAME TO agents;
    `);
  },
  // API keys belong to an owner, not an agent: an agent is picked by the
  // MCP host's device name and agent path.
  3: (d) => {
    d.exec(`
      CREATE TABLE agents_new (
        id TEXT PRIMARY KEY,
        owner_hash TEXT NOT NULL,
        name TEXT NOT NULL,
        ens_subname TEXT UNIQUE,
        device TEXT,
        path TEXT,
        address TEXT NOT NULL,
        encrypted_private_key TEXT NOT NULL,
        max_per_tx INTEGER NOT NULL,
        daily_limit INTEGER NOT NULL,
        spent_today INTEGER NOT NULL DEFAULT 0,
        last_reset_at TEXT NOT NULL,
        mist_wallet TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        UNIQUE (owner_hash, name),
        UNIQUE (owner_hash, device, path)
      );
      INSERT INTO agents_new (id, owner_hash, name, ens_subname, address, encrypted_private_key,
        max_per_tx, daily_limit, spent_today, last_reset_at, mist_wallet, created_at)
      SELECT id, owner_hash, name, ens_subname, address, encrypted_private_key,
        max_per_tx, daily_limit, spent_today, last_reset_at, mist_wallet, created_at
      FROM agents;
      DROP TABLE agents;
      ALTER TABLE agents_new RENAME TO agents;
    `);
  },
};
const VERSION = Math.max(...Object.keys(MIGRATIONS).map(Number));

function migrate(d: DatabaseSync) {
  let version = (d.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  const fresh = !d.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agents'").get();
  if (fresh) {
    d.exec(SCHEMA);
    version = VERSION;
  } else if (version === 0) {
    version = 1;
  }
  d.exec('PRAGMA foreign_keys = OFF; BEGIN;');
  try {
    for (let v = version + 1; v <= VERSION; v++) MIGRATIONS[v](d);
    d.exec(SCHEMA); // tables added since, if missing
    d.exec(`PRAGMA user_version = ${version > VERSION ? version : VERSION}; COMMIT;`);
  } catch (e) {
    d.exec('ROLLBACK;');
    throw e;
  } finally {
    d.exec('PRAGMA foreign_keys = ON;');
  }
}

export const now = () => new Date().toISOString();
