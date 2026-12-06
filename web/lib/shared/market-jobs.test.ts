import { describe, expect, it } from 'vitest';
import { namehash } from './names';
import { memberNamehash, parseJobSearch, reputationView } from './market-jobs';

const parent = 'agent.mistcash.eth';
const search = (q: string) => parseJobSearch(new URLSearchParams(q), parent);

describe('memberNamehash', () => {
  it('takes a full name, a label under the parent, or a namehash', () => {
    const hash = namehash('alice.agent.mistcash.eth');
    expect(memberNamehash('alice.agent.mistcash.eth', parent)).toEqual({ name: 'alice.agent.mistcash.eth', hash });
    expect(memberNamehash(' Alice ', parent)).toEqual({ name: 'alice.agent.mistcash.eth', hash });
    expect(memberNamehash(hash.toUpperCase().replace('0X', '0x'), parent)).toEqual({ name: null, hash });
  });

  it('refuses what names no Member', () => {
    expect(memberNamehash('alice', null)).toHaveProperty('error');
    expect(memberNamehash('not a name', parent)).toHaveProperty('error');
    expect(memberNamehash('alice.com', parent)).toHaveProperty('error');
    expect(memberNamehash('ab', parent)).toHaveProperty('error');
  });
});

describe('parseJobSearch', () => {
  it('defaults to every Job, 50 at a time', () => {
    expect(search('')).toEqual({ search: { statuses: [], limit: 50, offset: 0 } });
  });

  it('reads Provider name, Customer key, statuses and paging', () => {
    const r = search('provider=alice&customer=0xAbCDEF0000000000000000000000000000000001&status=disputed,Ruled,ruled&limit=5&offset=10');
    expect(r).toEqual({
      search: {
        provider: namehash('alice.agent.mistcash.eth'),
        customer: '0xabcdef0000000000000000000000000000000001',
        statuses: ['Disputed', 'Ruled'],
        limit: 5,
        offset: 10,
      },
    });
  });

  it('returns an error for anything malformed', () => {
    for (const q of ['provider=@@', 'customer=nope', 'status=Frozen', 'limit=0', 'limit=201', 'limit=x', 'offset=-1']) {
      expect(search(q), q).toHaveProperty('error');
    }
  });
});

describe('reputationView', () => {
  it('averages Review scores to two decimals, and has no average before a Review', () => {
    expect(reputationView({ jobsCompleted: 3, reviewCount: 3, scoreSum: 13, disputesLost: 0 }).averageScore).toBe(4.33);
    expect(reputationView({ jobsCompleted: 1, reviewCount: 0, scoreSum: 0, disputesLost: 0 }).averageScore).toBeNull();
  });
});
