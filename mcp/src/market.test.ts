import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { customerTools, schemas } from './market.js';

const parse = (tool: keyof typeof schemas, input: unknown) => z.object(schemas[tool]).safeParse(input);
const call = () => vi.fn(async () => ({ ok: true })) as never;

describe('find_services', () => {
  it('lists Services with the filters as a query string', async () => {
    const c = call();
    await customerTools.find_services(c, { query: 'summarize paper', tag: 'research', sort: 'price_asc', limit: 5 });
    expect(c).toHaveBeenCalledWith('GET', '/api/market/services?q=summarize+paper&tag=research&sort=price_asc&limit=5');
  });

  it('lists every live Service when given no filters', async () => {
    const c = call();
    await customerTools.find_services(c, {});
    expect(c).toHaveBeenCalledWith('GET', '/api/market/services');
  });

  it('refuses an unknown sort', () => {
    expect(parse('find_services', { sort: 'cheapest' }).success).toBe(false);
  });
});

describe('hire_service', () => {
  it('sends the Service id and the brief', async () => {
    const c = call();
    await customerTools.hire_service(c, { serviceId: 'abc', brief: 'Summarize https://arxiv.org/abs/1' });
    expect(c).toHaveBeenCalledWith('POST', '/api/mcp/market/hire', { serviceId: 'abc', brief: 'Summarize https://arxiv.org/abs/1' });
  });

  it('needs both', () => {
    expect(parse('hire_service', { serviceId: 'abc' }).success).toBe(false);
    expect(parse('hire_service', { serviceId: '', brief: 'x' }).success).toBe(false);
    expect(parse('hire_service', { serviceId: 'abc', brief: '' }).success).toBe(false);
  });
});

describe('Job actions', () => {
  it('post to the Job\'s route', async () => {
    const c = call();
    await customerTools.accept_delivery(c, { jobId: '12' });
    await customerTools.request_revision(c, { jobId: '12', note: 'Add sources.' });
    await customerTools.dispute_job(c, { jobId: '12', statement: 'Section 3 is missing.' });
    expect((c as unknown as ReturnType<typeof vi.fn>).mock.calls).toEqual([
      ['POST', '/api/mcp/market/jobs/12/accept', {}],
      ['POST', '/api/mcp/market/jobs/12/revise', { note: 'Add sources.' }],
      ['POST', '/api/mcp/market/jobs/12/dispute', { statement: 'Section 3 is missing.' }],
    ]);
  });

  it('take a Job number, not a path', () => {
    for (const tool of ['accept_delivery', 'request_revision', 'dispute_job', 'review_job'] as const) {
      for (const bad of ['', '0', '../1', '1/accept', '-3', 'abc']) {
        expect(parse(tool, { jobId: bad, note: 'x', statement: 'x', score: 3 }).success).toBe(false);
      }
      expect(parse(tool, { jobId: '7', note: 'x', statement: 'x', score: 3 }).success).toBe(true);
    }
  });
});

describe('review_job', () => {
  it('sends the score and the note', async () => {
    const c = call();
    await customerTools.review_job(c, { jobId: '12', score: 5, note: 'Clear and fast.' });
    await customerTools.review_job(c, { jobId: '12', score: 3 });
    expect((c as unknown as ReturnType<typeof vi.fn>).mock.calls).toEqual([
      ['POST', '/api/mcp/market/jobs/12/review', { score: 5, note: 'Clear and fast.' }],
      ['POST', '/api/mcp/market/jobs/12/review', { score: 3 }],
    ]);
  });

  it('takes scores 1 to 5 only', () => {
    for (const bad of [0, 6, -1, 2.5, '5']) expect(parse('review_job', { jobId: '1', score: bad }).success).toBe(false);
    for (const good of [1, 2, 3, 4, 5]) expect(parse('review_job', { jobId: '1', score: good }).success).toBe(true);
  });

  it('caps the note at 280 bytes of UTF-8', () => {
    expect(parse('review_job', { jobId: '1', score: 5, note: 'a'.repeat(280) }).success).toBe(true);
    expect(parse('review_job', { jobId: '1', score: 5, note: 'a'.repeat(281) }).success).toBe(false);
    expect(parse('review_job', { jobId: '1', score: 5, note: 'é'.repeat(140) }).success).toBe(true);
    expect(parse('review_job', { jobId: '1', score: 5, note: 'é'.repeat(141) }).success).toBe(false);
  });
});
