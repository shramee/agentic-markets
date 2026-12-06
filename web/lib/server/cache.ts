// A short-lived in-memory cache for chain reads the backend repeats. Callers
// that ask for a key while its read is running share that one promise, and a
// result is reused for `ttlMs`. A failed read is not kept. Entries are dropped
// with `delete`, so a write can make the next read fresh.
import 'server-only';

interface Entry<V> {
  value: Promise<V>;
  /** Infinity while the read runs, then the time the result stops being served. */
  expires: number;
}

/** Keys held before expired entries are swept out. */
const SWEEP_AT = 1_000;

export class TtlCache<V> {
  private entries = new Map<string, Entry<V>>();

  constructor(
    readonly ttlMs: number,
    private now: () => number = Date.now,
  ) {}

  /** The cached value for `key`, or the result of `load`, which concurrent callers share. */
  get(key: string, load: () => Promise<V>): Promise<V> {
    const hit = this.entries.get(key);
    if (hit && hit.expires > this.now()) return hit.value;
    if (this.entries.size >= SWEEP_AT) this.sweep();
    const entry: Entry<V> = { value: undefined as never, expires: Infinity };
    // A read that finishes after `delete` or a newer read is not stored: it may predate the write that dropped it.
    entry.value = (async () => load())().then(
      (value) => {
        if (this.entries.get(key) === entry) entry.expires = this.now() + this.ttlMs;
        return value;
      },
      (error) => {
        if (this.entries.get(key) === entry) this.entries.delete(key);
        throw error;
      },
    );
    this.entries.set(key, entry);
    return entry.value;
  }

  /** Forget `key`: the next `get` reads again, and a read already running is not stored. */
  delete(key: string) {
    this.entries.delete(key);
  }

  clear() {
    this.entries.clear();
  }

  private sweep() {
    const at = this.now();
    for (const [key, entry] of this.entries) if (entry.expires <= at) this.entries.delete(key);
  }
}

const g = globalThis as { __ttlCaches?: Map<string, TtlCache<never>> };

/** The process-wide cache called `name`, so every route bundle shares one set of entries and one set of invalidations. */
export function cacheOf<V>(name: string, ttlMs: number): TtlCache<V> {
  const all = (g.__ttlCaches ??= new Map());
  let cache = all.get(name);
  if (!cache) all.set(name, (cache = new TtlCache<never>(ttlMs)));
  return cache as unknown as TtlCache<V>;
}
