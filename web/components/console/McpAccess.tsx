'use client';

import { useCallback, useEffect, useState } from 'react';
import { CodeBlock } from '@/components/CodeBlock';
import { useMist } from '@/lib/client/MistProvider';
import { BUILD_COMMAND, CLIENTS, KEY_PLACEHOLDER, mcpTools } from '@/lib/shared/mcpInstall';

interface ApiKey {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'never');

/** Owner-level API keys. One key serves every agent; device name and path pick which. */
export function McpAccess() {
  const { api, config, consoleKey, runTask, task } = useMist();
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [label, setLabel] = useState('');
  const [fresh, setFresh] = useState<string | null>(null);
  const [clientId, setClientId] = useState<(typeof CLIENTS)[number]['id']>(CLIENTS[0].id);
  const client = CLIENTS.find((c) => c.id === clientId) ?? CLIENTS[0];

  const load = useCallback(async () => setKeys((await api<{ keys: ApiKey[] }>('/api/keys')).keys), [api]);
  useEffect(() => {
    if (consoleKey) void load().catch(() => {});
  }, [consoleKey, load]);

  const create = () =>
    runTask('Creating an MCP key', ['Issuing key'], async () => {
      const { apiKey } = await api<{ apiKey: string }>('/api/keys', { method: 'POST', body: JSON.stringify({ label: label || 'MCP key' }) });
      setFresh(apiKey);
      setLabel('');
      await load();
    });

  const revoke = (k: ApiKey) =>
    runTask(`Revoking ${k.label}`, ['Revoking key'], async () => {
      await api(`/api/keys/${k.id}`, { method: 'DELETE' });
      await load();
    });

  return (
    <section className="panel mcp">
      <div className="panel-head">
        <h2>
          <span className="panel-index">02</span>MCP access
        </h2>
      </div>
      <div className="panel-body">
        <p className="faint" style={{ margin: 0, fontSize: 13 }}>
          One key for all your agents. Each MCP host sends its device name and agent path, and runs as the agent bound to them.
          A new device or folder gets its own agent automatically.
        </p>

        <div className="stack-sm">
          <strong style={{ fontSize: 13 }}>1. Build the server</strong>
          <CodeBlock code={BUILD_COMMAND} label="From the funded-agents checkout" />
        </div>

        <div className="stack-sm">
          <strong style={{ fontSize: 13 }}>2. Create a key</strong>
          {fresh ? (
            <div className="notice">
              Your key is in the config below. <strong style={{ color: 'var(--coral)' }}>It is shown once.</strong>{' '}
              <button className="btn sm ghost" onClick={() => setFresh(null)}>
                I saved the key
              </button>
            </div>
          ) : (
            <div className="row">
              <input className="input" placeholder="Label, e.g. laptop" value={label} onChange={(e) => setLabel(e.target.value)} aria-label="Key label" />
              <button className="btn" onClick={create} disabled={!!task}>
                New key
              </button>
            </div>
          )}
        </div>

        <div className="stack-sm">
          <strong style={{ fontSize: 13 }}>3. Add it to your MCP host</strong>
          <div className="row">
            {CLIENTS.map((c) => (
              <button key={c.id} className={`btn sm${c.id === clientId ? '' : ' ghost'}`} onClick={() => setClientId(c.id)}>
                {c.name}
              </button>
            ))}
          </div>
          <CodeBlock code={client.snippet(config.mcp, fresh ?? KEY_PLACEHOLDER)} label={client.where} />
          <span className="faint" style={{ fontSize: 12 }}>
            Optional env: <code>MIST_AGENT_DEVICE</code> (default: hostname) and <code>MIST_AGENT_PATH</code> (default: the
            client&apos;s workspace root, else its working directory).
          </span>
        </div>

        <div className="stack-sm">
          <strong style={{ fontSize: 13 }}>4. Ask the agent to call get_agent_wallet</strong>
          <span className="faint" style={{ fontSize: 12 }}>
            The first call from a new device and path creates its agent; fund it from its card. Tools:{' '}
            {mcpTools(!!config.ensParent).map((t, i) => (
              <span key={t.name}>
                {i > 0 && ', '}
                <code>{t.name}</code>
              </span>
            ))}
            . The full instructions are at <a href="/llms.txt">/llms.txt</a>.
          </span>
        </div>

        {keys.length > 0 && (
          <table className="log">
            <tbody>
              {keys.map((k) => (
                <tr key={k.id}>
                  <td>{k.label}</td>
                  <td className="faint">used {when(k.lastUsedAt)}</td>
                  <td>
                    <button className="iconbtn" onClick={() => revoke(k)} disabled={!!task}>
                      revoke
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
