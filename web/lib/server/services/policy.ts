// PolicyService: per-agent spend caps, checked before the server signs.
// Amounts are USDC base units. The daily window resets at 00:00 UTC.

export interface Policy {
  max_per_tx: number;
  daily_limit: number;
  spent_today: number;
  last_reset_at: string;
}

export type PolicyResult =
  | { ok: true; spentToday: number; remaining: number }
  | { ok: false; reason: string; remaining: number };

const day = (iso: string | Date) => new Date(iso).toISOString().slice(0, 10);

/** Today's spend so far: zero once the stored window is from an earlier UTC day. */
export function spentToday(p: Policy, at = new Date()): number {
  return day(p.last_reset_at) === day(at) ? p.spent_today : 0;
}

export function remaining(p: Policy, at = new Date()): number {
  return Math.max(0, p.daily_limit - spentToday(p, at));
}

/** `format` renders base units for the refusal message, e.g. `2.5 USDC`. */
export function check(p: Policy, amount: number, format: (units: number) => string, at = new Date()): PolicyResult {
  const left = remaining(p, at);
  if (!Number.isSafeInteger(amount) || amount <= 0) return { ok: false, reason: 'Amount must be above zero.', remaining: left };
  if (amount > p.max_per_tx) return { ok: false, reason: `Over the per-transaction cap of ${format(p.max_per_tx)}.`, remaining: left };
  if (amount > left) return { ok: false, reason: `Over the daily limit: ${format(left)} left today.`, remaining: left };
  return { ok: true, spentToday: spentToday(p, at) + amount, remaining: left - amount };
}

export function validLimits(maxPerTx: number, dailyLimit: number): string | null {
  if (!Number.isSafeInteger(maxPerTx) || maxPerTx <= 0) return 'maxPerTx must be above zero.';
  if (!Number.isSafeInteger(dailyLimit) || dailyLimit <= 0) return 'dailyLimit must be above zero.';
  if (maxPerTx > dailyLimit) return 'maxPerTx cannot exceed dailyLimit.';
  return null;
}
