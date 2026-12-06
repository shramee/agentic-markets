import { describe, expect, it, vi } from 'vitest';
import { TtlCache, cacheOf } from './cache';

vi.mock('server-only', () => ({}));

/** A clock the tests move by hand. */
const clock = () => {
  let t = 1_000;
  return { now: () => t, tick: (ms: number) => (t += ms) };
};

/** A read the test finishes by hand. */
const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
};

describe('TtlCache', () => {
  it('serves a value until its TTL ends, then reads again', async () => {
    const c = clock();
    const cache = new TtlCache<number>(5_000, c.now);
    const load = vi.fn(async () => load.mock.calls.length);
    expect(await cache.get('a', load)).toBe(1);
    c.tick(4_999);
    expect(await cache.get('a', load)).toBe(1);
    expect(load).toHaveBeenCalledTimes(1);
    c.tick(1);
    expect(await cache.get('a', load)).toBe(2);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('keeps keys apart', async () => {
    const cache = new TtlCache<string>(5_000);
    expect(await cache.get('a', async () => 'A')).toBe('A');
    expect(await cache.get('b', async () => 'B')).toBe('B');
    expect(await cache.get('a', async () => 'again')).toBe('A');
  });

  it('shares one read between callers that arrive while it runs', async () => {
    const cache = new TtlCache<number>(5_000);
    const read = deferred<number>();
    const load = vi.fn(() => read.promise);
    const all = Promise.all([cache.get('a', load), cache.get('a', load), cache.get('a', load)]);
    expect(load).toHaveBeenCalledTimes(1);
    read.resolve(7);
    expect(await all).toEqual([7, 7, 7]);
    expect(await cache.get('a', load)).toBe(7);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('counts the TTL from when the read finishes', async () => {
    const c = clock();
    const cache = new TtlCache<number>(5_000, c.now);
    const read = deferred<number>();
    const first = cache.get('a', () => read.promise);
    c.tick(20_000);
    read.resolve(1);
    await first;
    const load = vi.fn(async () => 2);
    expect(await cache.get('a', load)).toBe(1);
    expect(load).not.toHaveBeenCalled();
  });

  it('does not keep a failed read, and every waiting caller sees the failure', async () => {
    const cache = new TtlCache<number>(5_000);
    const read = deferred<number>();
    const waiting = [cache.get('a', () => read.promise), cache.get('a', () => read.promise)];
    read.reject(new Error('rpc down'));
    await expect(waiting[0]).rejects.toThrow('rpc down');
    await expect(waiting[1]).rejects.toThrow('rpc down');
    expect(await cache.get('a', async () => 3)).toBe(3);
  });

  it('turns a loader that throws at once into a rejected read', async () => {
    const cache = new TtlCache<number>(5_000);
    await expect(
      cache.get('a', () => {
        throw new Error('bad config');
      }),
    ).rejects.toThrow('bad config');
    expect(await cache.get('a', async () => 4)).toBe(4);
  });

  it('delete makes the next read fresh', async () => {
    const cache = new TtlCache<number>(5_000);
    let n = 0;
    const load = async () => ++n;
    expect(await cache.get('a', load)).toBe(1);
    cache.delete('a');
    expect(await cache.get('a', load)).toBe(2);
  });

  it('does not store a read that was running when its key was deleted', async () => {
    const cache = new TtlCache<string>(5_000);
    const before = deferred<string>();
    const stale = cache.get('a', () => before.promise);
    cache.delete('a'); // a write landed
    expect(await cache.get('a', async () => 'after write')).toBe('after write');
    before.resolve('before write');
    expect(await stale).toBe('before write');
    expect(await cache.get('a', async () => 'unused')).toBe('after write');
  });

  it('clear drops every key', async () => {
    const cache = new TtlCache<number>(5_000);
    await cache.get('a', async () => 1);
    await cache.get('b', async () => 2);
    cache.clear();
    expect(await cache.get('a', async () => 3)).toBe(3);
    expect(await cache.get('b', async () => 4)).toBe(4);
  });

  it('sweeps expired keys once many are held', async () => {
    const c = clock();
    const cache = new TtlCache<number>(1_000, c.now);
    for (let i = 0; i < 1_000; i++) await cache.get(`k${i}`, async () => i);
    c.tick(1_000);
    await cache.get('fresh', async () => 0);
    expect((cache as unknown as { entries: Map<string, unknown> }).entries.size).toBe(1);
  });
});

describe('cacheOf', () => {
  it('hands every caller the same cache for a name', async () => {
    const a = cacheOf<number>('shared-test', 5_000);
    expect(cacheOf<number>('shared-test', 5_000)).toBe(a);
    expect(cacheOf<number>('other-test', 5_000)).not.toBe(a);
  });
});
