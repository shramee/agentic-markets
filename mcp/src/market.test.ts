import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { providerJobPath, providerJobsPath, registerProviderTools } from './market.js';

type Config = { inputSchema: Record<string, z.ZodType> };
type Handler = (args: Record<string, unknown>) => Promise<unknown>;

/** Registers the Provider tools on a recording server and returns them by name. */
function tools() {
  const registered = new Map<string, { config: Config; handler: Handler }>();
  const server = { registerTool: (name: string, config: Config, handler: Handler) => registered.set(name, { config, handler }) };
  const call = vi.fn(async (..._args: unknown[]) => ({ ok: true }));
  const run = vi.fn((fn: () => Promise<unknown>) => fn());
  registerProviderTools({ server: server as never, call: call as never, run });
  /** Parses the arguments with the tool's schema, as the MCP server does, then runs it. */
  const invoke = (name: string, args: Record<string, unknown>) => {
    const t = registered.get(name)!;
    return t.handler(z.object(t.config.inputSchema).parse(args));
  };
  return { registered, call, invoke };
}

describe('Provider tools', () => {
  it('registers list_jobs, accept_job, decline_job and submit_delivery', () => {
    expect([...tools().registered.keys()]).toEqual(['list_jobs', 'accept_job', 'decline_job', 'submit_delivery']);
  });

  it('list_jobs filters by status and Job', async () => {
    const { call, invoke } = tools();
    await invoke('list_jobs', {});
    await invoke('list_jobs', { status: ['Funded', 'Accepted'] });
    await invoke('list_jobs', { jobId: 7 });
    expect(call.mock.calls).toEqual([
      ['GET', '/api/mcp/provider/jobs'],
      ['GET', '/api/mcp/provider/jobs?status=Funded%2CAccepted'],
      ['GET', '/api/mcp/provider/jobs?job=7'],
    ]);
  });

  it('accept_job and decline_job take the Job number as a number or a string', async () => {
    const { call, invoke } = tools();
    await invoke('accept_job', { jobId: 5 });
    await invoke('decline_job', { jobId: '6' });
    expect(call.mock.calls).toEqual([
      ['POST', '/api/mcp/provider/jobs/5/accept', {}],
      ['POST', '/api/mcp/provider/jobs/6/decline', {}],
    ]);
  });

  it('submit_delivery sends the work to the deliver route', async () => {
    const { call, invoke } = tools();
    await invoke('submit_delivery', { jobId: 9, delivery: 'Bonjour le monde' });
    expect(call).toHaveBeenCalledWith('POST', '/api/mcp/provider/jobs/9/deliver', { delivery: 'Bonjour le monde' });
  });

  it('rejects a Job number that is not a positive whole number, and an empty delivery', () => {
    const { invoke } = tools();
    for (const jobId of [0, -1, 1.5, 'abc', '0', '1; drop']) expect(() => invoke('accept_job', { jobId })).toThrow();
    expect(() => invoke('submit_delivery', { jobId: 1, delivery: '' })).toThrow();
    expect(() => invoke('list_jobs', { status: ['Bogus'] })).toThrow();
  });

  it('builds paths for the routes', () => {
    expect(providerJobPath('3', 'deliver')).toBe('/api/mcp/provider/jobs/3/deliver');
    expect(providerJobsPath({})).toBe('/api/mcp/provider/jobs');
  });
});
