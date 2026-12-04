// What only this browser knows: notes (their blindings are the only way to
// spend them), reserve key exchanges and used key indices. Clearing site data
// loses them.
import type { MistClient, StorageAdapter } from '@mistcash/sdk';
import { parseWallet, serializeWallet } from '@/lib/shared/wallet';

export function localStore(prefix: string): StorageAdapter {
  return {
    get: (key) => localStorage.getItem(`${prefix}:${key}`),
    set: (key, value) => localStorage.setItem(`${prefix}:${key}`, value),
  };
}

export async function loadWallet(client: MistClient, store: StorageAdapter) {
  const saved = parseWallet(await store.get('wallet'));
  client.notes = saved.notes;
  client.ukx = saved.ukx;
  await client.restoreKeyIndices();
}

export async function saveWallet(client: MistClient, store: StorageAdapter) {
  await store.set('wallet', serializeWallet(client));
}
