import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('../env', () => ({ env: () => ({ databasePath: ':memory:' }) }));
vi.mock('../chain', () => ({ mistChain: vi.fn(), sendFrom: vi.fn() }));
vi.mock('./ens', () => ({ EnsService: {} }));

import { MarketError } from './market';
import { bindPlan } from './members';

const name = 'alice.agent.mistcash.eth';
const eoa = '0x945D639e2f7Ae1a5da8a9817E07f7C499095F061' as const;
const other = '0x02E3759662E8465788db9b7b6A36CE4F42A508aB' as const;
const resolved = (over = {}) => ({ name, address: eoa as `0x${string}` | null, mistReceive: null, managed: true, owner: eoa as `0x${string}`, ...over });
const status = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(MarketError);
    return (e as MarketError).status;
  }
  throw new Error('Expected a MarketError');
};

describe('bindPlan', () => {
  it('binds an unbound name to the address it resolves to', () => {
    expect(bindPlan(name, resolved(), null, null)).toEqual({ action: 'bind', address: eoa });
    expect(bindPlan(name, resolved(), eoa.toLowerCase() as `0x${string}`, null)).toEqual({ action: 'bind', address: eoa });
  });

  it('keeps a binding that already matches, whatever the address case', () => {
    expect(bindPlan(name, resolved(), null, eoa.toLowerCase() as `0x${string}`).action).toBe('keep');
  });

  it('rebinds when the ENS address changed', () => {
    expect(bindPlan(name, resolved({ address: other }), null, eoa)).toEqual({ action: 'bind', address: other });
  });

  it('refuses an address the name does not resolve to', () => {
    expect(status(() => bindPlan(name, resolved(), other, null))).toBe(409);
  });

  it('refuses a name that is not registered or has no address record', () => {
    expect(status(() => bindPlan(name, null, null, null))).toBe(404);
    expect(status(() => bindPlan(name, resolved({ managed: false }), null, null))).toBe(404);
    expect(status(() => bindPlan(name, resolved({ address: null }), null, null))).toBe(409);
    expect(status(() => bindPlan(name, resolved({ address: null }), eoa, null))).toBe(409);
  });
});
