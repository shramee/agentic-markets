import { describe, expect, it } from 'vitest';
import { check as checkWith, remaining, spentToday, validLimits } from './policy';

const usdc = (u: number) => `${u / 1e6} USDC`;
const check = (p: Parameters<typeof checkWith>[0], amount: number, at?: Date) => checkWith(p, amount, usdc, at);

const at = new Date('2026-12-04T12:00:00Z');
const policy = { max_per_tx: 5_000_000, daily_limit: 20_000_000, spent_today: 12_000_000, last_reset_at: '2026-12-04T01:00:00Z' };

describe('PolicyService', () => {
  it('allows a spend under both caps and returns the new total', () => {
    expect(check(policy, 3_000_000, at)).toEqual({ ok: true, spentToday: 15_000_000, remaining: 5_000_000 });
  });

  it('refuses a spend over the per-transaction cap', () => {
    const r = check(policy, 6_000_000, at);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/per-transaction/);
  });

  it('refuses a spend over what is left today', () => {
    const r = check({ ...policy, spent_today: 18_000_000 }, 3_000_000, at);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/2 USDC left/);
  });

  it('resets the daily window on a new UTC day', () => {
    const next = new Date('2026-12-05T00:00:01Z');
    expect(spentToday(policy, next)).toBe(0);
    expect(remaining(policy, next)).toBe(20_000_000);
    expect(check({ ...policy, spent_today: 20_000_000 }, 5_000_000, next).ok).toBe(true);
  });

  it('refuses zero, negative and fractional amounts', () => {
    for (const a of [0, -1, 1.5]) expect(check(policy, a, at).ok).toBe(false);
  });

  it('validates limits', () => {
    expect(validLimits(5, 10)).toBeNull();
    expect(validLimits(11, 10)).toMatch(/exceed/);
    expect(validLimits(0, 10)).toMatch(/maxPerTx/);
  });
});
