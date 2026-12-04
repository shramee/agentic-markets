import { afterEach, describe, expect, it } from 'vitest';
import { hostIdentity, identityHeaders } from './identity.js';

afterEach(() => {
  delete process.env.MIST_AGENT_DEVICE;
  delete process.env.MIST_AGENT_PATH;
});

describe('hostIdentity', () => {
  it('prefers the env overrides', async () => {
    process.env.MIST_AGENT_DEVICE = 'studio';
    process.env.MIST_AGENT_PATH = '/work/bot';
    expect(await hostIdentity(async () => ({ roots: [{ uri: 'file:///elsewhere' }] }))).toEqual({ device: 'studio', path: '/work/bot' });
  });

  it("uses the client's first file root", async () => {
    process.env.MIST_AGENT_DEVICE = 'studio';
    const id = await hostIdentity(async () => ({ roots: [{ uri: 'https://x' }, { uri: 'file:///Users/me/research%20bot' }] }));
    expect(id).toEqual({ device: 'studio', path: '/Users/me/research bot' });
  });

  it('falls back to the working directory', async () => {
    process.env.MIST_AGENT_DEVICE = 'studio';
    expect((await hostIdentity(async () => Promise.reject(new Error('no roots')))).path).toBe(process.cwd());
    expect((await hostIdentity()).path).toBe(process.cwd());
  });

  it('URI-encodes the headers', () => {
    expect(identityHeaders({ device: 'Mac mini', path: '/a b/ü' })).toEqual({ 'x-agent-device': 'Mac%20mini', 'x-agent-path': '%2Fa%20b%2F%C3%BC' });
  });
});
