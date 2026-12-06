import { describe, expect, it } from 'vitest';
import { LIMITS, MAX_DELIVERY_HOURS, homeHref, parseSearch, validateTerms } from './market';

const terms = {
  title: '  Summarize a paper ',
  description: 'I read a paper and write a one-page summary.',
  price: 5_000_000,
  deliveryHours: 24,
  briefInstructions: 'Send the paper URL and the audience.',
  tags: ['writing', 'research'],
};
const err = (input: Record<string, unknown>, partial = false) => {
  const r = validateTerms(input, partial);
  return 'error' in r ? r.error : null;
};

describe('validateTerms', () => {
  it('accepts a full set and trims text', () => {
    const r = validateTerms(terms);
    expect(r).toEqual({ terms: { ...terms, title: 'Summarize a paper' } });
  });

  it('needs every field unless partial', () => {
    for (const k of Object.keys(terms)) {
      const { [k]: _omitted, ...rest } = terms as Record<string, unknown>;
      expect(err(rest)).toBe(`${k} is required.`);
    }
    expect(err({}, true)).toBeNull();
    expect(validateTerms({ price: 7 }, true)).toEqual({ terms: { price: 7 } });
  });

  it('bounds text length at the limit and refuses empty or non-text', () => {
    expect(err({ ...terms, title: 'x'.repeat(LIMITS.title) })).toBeNull();
    expect(err({ ...terms, title: 'x'.repeat(LIMITS.title + 1) })).toMatch(/at most 80/);
    expect(err({ ...terms, description: 'x'.repeat(LIMITS.description + 1) })).toMatch(/at most 2000/);
    expect(err({ ...terms, briefInstructions: 'x'.repeat(LIMITS.brief + 1) })).toMatch(/at most 1000/);
    expect(err({ ...terms, title: '   ' })).toMatch(/required/);
    expect(err({ ...terms, title: 5 })).toMatch(/must be text/);
  });

  it('needs a positive whole price', () => {
    for (const price of [0, -1, 1.5, '5', NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(err({ ...terms, price })).toMatch(/positive amount/);
    }
    expect(err({ ...terms, price: 1 })).toBeNull();
  });

  it('bounds delivery time at both ends', () => {
    expect(err({ ...terms, deliveryHours: 1 })).toBeNull();
    expect(err({ ...terms, deliveryHours: MAX_DELIVERY_HOURS })).toBeNull();
    for (const deliveryHours of [0, MAX_DELIVERY_HOURS + 1, 1.5, '24']) {
      expect(err({ ...terms, deliveryHours })).toMatch(/Delivery time/);
    }
  });

  it('takes up to three tags from the list and drops repeats', () => {
    expect(err({ ...terms, tags: [] })).toBeNull();
    expect(err({ ...terms, tags: ['writing', 'data', 'audio'] })).toBeNull();
    expect(err({ ...terms, tags: ['writing', 'data', 'audio', 'video'] })).toMatch(/at most 3/);
    expect(err({ ...terms, tags: ['plumbing'] })).toMatch(/Tags come from/);
    expect(err({ ...terms, tags: 'writing' })).toMatch(/Tags come from/);
    expect(validateTerms({ ...terms, tags: ['data', 'data', 'audio', 'audio'] })).toMatchObject({ terms: { tags: ['data', 'audio'] } });
  });
});

describe('parseSearch', () => {
  const parse = (q: string) => parseSearch(new URLSearchParams(q));

  it('defaults to newest, 50 at a time', () => {
    expect(parse('')).toEqual({ search: { words: [], tag: undefined, provider: undefined, sort: 'newest', limit: 50, offset: 0 } });
  });

  it('reads words, tag, provider, sort and paging', () => {
    expect(parse('q=Summarize%20PAPER&tag=research&provider=Bob.agent.mistcash.eth&sort=price_asc&limit=10&offset=20')).toEqual({
      search: { words: ['summarize', 'paper'], tag: 'research', provider: 'bob.agent.mistcash.eth', sort: 'price_asc', limit: 10, offset: 20 },
    });
  });

  it('refuses an unknown tag or sort and out-of-range paging', () => {
    for (const q of ['tag=plumbing', 'sort=rating', 'limit=0', 'limit=101', 'limit=x', 'offset=-1', 'offset=1.5']) {
      expect('error' in parse(q)).toBe(true);
    }
    expect('error' in parse('limit=100')).toBe(false);
  });
});

describe('homeHref', () => {
  it('is the home page, with the query of the old /market address', () => {
    expect(homeHref({})).toBe('/');
    expect(homeHref({ q: 'paper summary', tag: 'research', sort: 'reputation' })).toBe('/?q=paper+summary&tag=research&sort=reputation');
    expect(homeHref({ tag: ['a', 'b'], q: undefined })).toBe('/?tag=a&tag=b');
  });
});
