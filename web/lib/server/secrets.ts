import 'server-only';
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { env } from './env';

let key: Buffer | undefined;
const encKey = () => (key ??= scryptSync(env().keySecret, 'funded-agents/agent-keys/v1', 32));

/** AES-256-GCM under KEY_ENCRYPTION_SECRET: `v1.<iv>.<tag>.<ciphertext>`, base64url. */
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', encKey(), iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv, c.getAuthTag(), ct].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
}

export function decrypt(sealed: string): string {
  const [v, iv, tag, ct] = sealed.split('.');
  if (v !== 'v1') throw new Error('Unknown key encryption version');
  const d = createDecipheriv('aes-256-gcm', encKey(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** A fresh agent API key; only its hash is stored. */
export function newApiKey(): string {
  return `mist_ak_${randomBytes(24).toString('base64url')}`;
}
