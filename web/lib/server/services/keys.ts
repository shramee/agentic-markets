// KeyService: owner-level API keys for MCP. One key serves every agent the
// owner runs; the MCP host's device name and agent path pick the agent.
import 'server-only';
import { randomUUID } from 'node:crypto';
import { db, now, type ApiKeyRow } from '../db';
import { newApiKey, sha256 } from '../secrets';

export interface ApiKeyView {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
}

const view = (k: ApiKeyRow): ApiKeyView => ({ id: k.id, label: k.label, createdAt: k.created_at, lastUsedAt: k.last_used_at });

export const KeyService = {
  /** A new key: returned once, stored only as a hash. */
  create(ownerHash: string, label: string): { key: ApiKeyView; apiKey: string } {
    const apiKey = newApiKey();
    const row: ApiKeyRow = { id: randomUUID(), owner_hash: ownerHash, label: label.trim().slice(0, 40) || 'MCP key', key_hash: sha256(apiKey), created_at: now(), last_used_at: null };
    db()
      .prepare('INSERT INTO api_keys (id, owner_hash, label, key_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(row.id, row.owner_hash, row.label, row.key_hash, row.created_at);
    return { key: view(row), apiKey };
  },

  list(ownerHash: string): ApiKeyView[] {
    return (db().prepare('SELECT * FROM api_keys WHERE owner_hash = ? ORDER BY created_at DESC').all(ownerHash) as unknown as ApiKeyRow[]).map(view);
  },

  revoke(ownerHash: string, id: string): boolean {
    return db().prepare('DELETE FROM api_keys WHERE id = ? AND owner_hash = ?').run(id, ownerHash).changes > 0;
  },

  /** The owner behind an API key, or null. Marks the key used. */
  owner(apiKey: string): string | null {
    const row = db().prepare('SELECT * FROM api_keys WHERE key_hash = ?').get(sha256(apiKey)) as ApiKeyRow | undefined;
    if (!row) return null;
    db().prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(now(), row.id);
    return row.owner_hash;
  },
};
