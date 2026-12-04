'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Hex } from 'viem';
import { CodeBlock } from '@/components/CodeBlock';
import { JOIN, SPEND, useMist } from '@/lib/client/MistProvider';
import { fromUnits, toUnits, type PublicConfig } from '@/lib/shared/config';
import { validLabel } from '@/lib/shared/names';
import { AddressLink, TxLink } from './Links';
import { useToken } from './format';

interface TxLog {
  id: number;
  type: 'fund' | 'x402' | 'private_pay' | 'transfer';
  to_target: string;
  amount: number;
  tx_hash: string;
  created_at: string;
}

interface Agent {
  id: string;
  name: string;
  ensSubname: string | null;
  address: Hex;
  maxPerTx: number;
  dailyLimit: number;
  spentToday: number;
  remainingDailyLimit: number;
  balanceUsdc: string;
  balanceNative: string;
  shieldedUsdc: string;
  logs: TxLog[];
}

interface Created {
  agentId: string;
  name: string;
  ensSubname: string | null;
  address: Hex;
  apiKey: string;
}

export function mcpSnippet(config: PublicConfig, apiKey: string) {
  return JSON.stringify(
    {
      mcpServers: {
        'mist-agent': {
          command: 'node',
          args: [config.mcp.serverPath],
          env: { MIST_AGENT_API_URL: config.mcp.apiUrl, MIST_AGENT_API_KEY: apiKey },
        },
      },
    },
    null,
    2,
  );
}

export function AgentFleet() {
  const t = useToken();
  const { api, consoleKey, task } = useMist();
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [spawning, setSpawning] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const { agents } = await api<{ agents: Agent[] }>('/api/agents');
      setAgents(agents);
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [api]);

  useEffect(() => {
    if (consoleKey) void load();
  }, [consoleKey, load]);

  // Agents spend on their own (MCP), so keep balances fresh while idle.
  useEffect(() => {
    if (task) return;
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, [load, task]);

  return (
    <section className="panel fleet">
      <div className="panel-head">
        <h2>
          <span className="panel-index">02</span>Agent fleet
        </h2>
        <div className="row" style={{ gap: 8 }}>
          <button className="iconbtn" onClick={() => void load()}>
            refresh
          </button>
          <button className="btn sm coral" onClick={() => setSpawning(true)} disabled={!!task}>
            + Spawn anonymous agent
          </button>
        </div>
      </div>
      <div className="panel-body">
        {loadError && <div className="notice error">{loadError}</div>}
        {agents === null ? (
          <div className="empty">Loading agents…</div>
        ) : agents.length === 0 ? (
          <div className="empty">
            No agents yet. Spawn one: it gets a fresh wallet, a <code>.eth</code> name and one API key for MCP.
          </div>
        ) : (
          <div className="agents">
            {agents.map((a) => (
              <AgentCard key={a.id} agent={a} onChange={load} />
            ))}
          </div>
        )}
      </div>
      {spawning && <SpawnModal onClose={() => (setSpawning(false), void load())} />}
    </section>
  );
}

function SpawnModal({ onClose }: { onClose: () => void }) {
  const t = useToken();
  const { config, shielded, runTask, treasury, api, task, error } = useMist();
  const [form, setForm] = useState({ name: '', fundAmount: '10', maxPerTx: '1', dailyLimit: '5' });
  const [created, setCreated] = useState<Created | null>(null);
  const [funded, setFunded] = useState<Hex | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  let fund = 0n;
  let problem: string | null = null;
  try {
    fund = toUnits(form.fundAmount || '0', t.decimals);
    if (Number(toUnits(form.maxPerTx || '0', t.decimals)) <= 0 || Number(toUnits(form.dailyLimit || '0', t.decimals)) <= 0) problem = 'Caps must be above zero.';
    else if (toUnits(form.maxPerTx, t.decimals) > toUnits(form.dailyLimit, t.decimals)) problem = 'The per-transaction cap cannot exceed the daily limit.';
  } catch {
    problem = 'Amounts look like 2.5.';
  }
  if (!problem && form.name && !validLabel(form.name)) problem = 'Names are 3–32 characters: a-z, 0-9 and inner hyphens.';
  if (!problem && fund > shielded) problem = `Your treasury holds ${t.format(shielded)} ${t.symbol}.`;

  const spawn = async () => {
    const stages = ['Creating wallet & ENS name', ...(fund > 0n ? [...JOIN, ...SPEND, 'Logging the funding'] : [])];
    await runTask(`Spawning ${form.name}`, stages, async (step) => {
      const c = await api<Created>('/api/agents', {
        method: 'POST',
        body: JSON.stringify({ name: form.name, maxPerTx: form.maxPerTx, dailyLimit: form.dailyLimit }),
      });
      // Keep the key on screen even if funding fails: it is shown only once.
      setCreated(c);
      if (fund === 0n || !treasury) return;
      const txHash = await treasury.fundAgentWallet(c.address, fund);
      step('Logging the funding');
      await api(`/api/agents/${c.agentId}/fund`, { method: 'POST', body: JSON.stringify({ txHash }) });
      setFunded(txHash);
    });
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Spawn anonymous agent">
      <div className="modal">
        <div className="panel-head">
          <h2>{created ? 'Agent ready' : 'Spawn anonymous agent'}</h2>
          {!task && (
            <button className="iconbtn" onClick={onClose}>
              close
            </button>
          )}
        </div>
        {!created ? (
          <div className="panel-body">
            <label className="field">
              Name
              <div className={config.ensParent ? 'input-suffix' : ''}>
                <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value.toLowerCase() })} placeholder="research-bot" autoFocus />
                {config.ensParent && <span>.{config.ensParent}</span>}
              </div>
            </label>
            <label className="field">
              Fund from treasury
              <div className="input-suffix">
                <input className="input" inputMode="decimal" value={form.fundAmount} onChange={set('fundAmount')} />
                <span>{t.symbol}</span>
              </div>
            </label>
            <div className="grid-2">
              <label className="field">
                Max per transaction
                <div className="input-suffix">
                  <input className="input" inputMode="decimal" value={form.maxPerTx} onChange={set('maxPerTx')} />
                  <span>{t.symbol}</span>
                </div>
              </label>
              <label className="field">
                Daily limit
                <div className="input-suffix">
                  <input className="input" inputMode="decimal" value={form.dailyLimit} onChange={set('dailyLimit')} />
                  <span>{t.symbol}</span>
                </div>
              </label>
            </div>
            <p className="faint" style={{ margin: 0, fontSize: 13 }}>
              The server makes a fresh wallet and its ENS name. Your browser then proves one withdrawal from the treasury into
              that wallet, and a relayer submits it, so the agent has no on-chain link to you.
            </p>
            {problem && form.name && <div className="notice">{problem}</div>}
            <button className="btn coral block" disabled={!!task || !form.name || !!problem} onClick={spawn}>
              Spawn and fund {fund > 0n ? `${fromUnits(fund, t.decimals)} ${t.symbol}` : ''}
            </button>
          </div>
        ) : (
          <div className="panel-body">
            <div className={`notice ${funded ? 'ok' : error ? 'error' : ''}`}>
              <strong>{created.ensSubname ?? created.name}</strong>{' '}
              {funded ? (
                <>
                  is funded. <TxLink hash={funded} />
                </>
              ) : task ? (
                'exists. Funding it now…'
              ) : error ? (
                <>exists, but funding failed: {error}. Top it up from its card.</>
              ) : (
                'exists, with no funds yet.'
              )}
            </div>
            <p className="muted" style={{ margin: 0 }}>
              Paste this into your agent&apos;s MCP config. <strong style={{ color: 'var(--coral)' }}>The key is shown once.</strong>
            </p>
            <CodeBlock code={mcpSnippet(config, created.apiKey)} label="mcpServers" />
            <button className="btn block" disabled={!!task} onClick={onClose}>
              I saved the key
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

const TYPE_LABEL: Record<TxLog['type'], string> = { fund: 'Funded', x402: 'x402', private_pay: 'Private pay', transfer: 'Transfer' };

function AgentCard({ agent, onChange }: { agent: Agent; onChange: () => Promise<void> }) {
  const t = useToken();
  const { config, api, runTask, treasury, task, shielded } = useMist();
  const [editing, setEditing] = useState(false);
  const [policy, setPolicy] = useState({ maxPerTx: fromUnits(agent.maxPerTx, t.decimals), dailyLimit: fromUnits(agent.dailyLimit, t.decimals) });
  const [topUp, setTopUp] = useState('');
  const [newKey, setNewKey] = useState<string | null>(null);
  const used = agent.dailyLimit ? Math.min(100, (agent.spentToday / agent.dailyLimit) * 100) : 0;

  const savePolicy = () =>
    runTask(`Updating ${agent.name} caps`, ['Saving policy'], async () => {
      await api(`/api/agents/${agent.id}/policy`, { method: 'PATCH', body: JSON.stringify(policy) });
      setEditing(false);
      await onChange();
    });

  const fund = async () => {
    const amount = toUnits(topUp || '0', t.decimals);
    await runTask(`Topping up ${agent.name}`, [...JOIN, ...SPEND, 'Logging the funding'], async (step) => {
      if (!treasury) throw new Error('Unlock your MIST identity first.');
      const txHash = await treasury.fundAgentWallet(agent.address, amount);
      step('Logging the funding');
      await api(`/api/agents/${agent.id}/fund`, { method: 'POST', body: JSON.stringify({ txHash }) });
      setTopUp('');
      await onChange();
    });
  };

  const sweep = () =>
    runTask(`Sweeping ${agent.name} inbox`, ['Proving on the server', 'Relayer submitting'], async () => {
      await api(`/api/agents/${agent.id}/sweep`, { method: 'POST' });
      await onChange();
    });

  const rotate = () =>
    runTask(`New key for ${agent.name}`, ['Issuing key'], async () => {
      const { apiKey } = await api<{ apiKey: string }>(`/api/agents/${agent.id}/rotate-key`, { method: 'POST' });
      setNewKey(apiKey);
    });

  let topUpUnits = 0n;
  try {
    topUpUnits = toUnits(topUp || '0', t.decimals);
  } catch {}

  return (
    <article className="agent">
      <header className="agent-head">
        <div>
          <h3>{agent.name}</h3>
          {agent.ensSubname && <div className="faint" style={{ fontSize: 12 }}>{agent.ensSubname}</div>}
          <AddressLink address={agent.address} />
        </div>
        <span className="tag azure">
          <span className="dot" /> MCP
        </span>
      </header>

      <div className="agent-stats">
        <div className="stat">
          <span className="stat-label">{t.symbol}</span>
          <span className="agent-num">{t.format(toUnits(agent.balanceUsdc, t.decimals))}</span>
        </div>
        <div className="stat">
          <span className="stat-label">Gas</span>
          <span className="agent-num">
            {Number(agent.balanceNative).toLocaleString(undefined, { maximumFractionDigits: 4 })} <small className="faint">{config.nativeSymbol}</small>
          </span>
        </div>
        <div className="stat">
          <span className="stat-label">Shielded inbox</span>
          <span className="agent-num">
            {t.format(toUnits(agent.shieldedUsdc, t.decimals))}
            {Number(agent.shieldedUsdc) > 0 && (
              <button className="iconbtn" onClick={sweep} disabled={!!task} title="Withdraw private payments to the agent wallet">
                sweep →
              </button>
            )}
          </span>
        </div>
      </div>

      <div className="stack-sm">
        <div className="row" style={{ justifyContent: 'space-between', fontSize: 13 }}>
          <span className="muted">
            Spent today {t.format(agent.spentToday)} / {t.format(agent.dailyLimit)}
          </span>
          <span className="faint">max {t.format(agent.maxPerTx)} per tx</span>
        </div>
        <div className={`meter ${used > 80 ? 'hot' : ''}`}>
          <div style={{ width: `${used}%` }} />
        </div>
      </div>

      {editing ? (
        <div className="stack-sm">
          <div className="grid-2">
            <label className="field">
              Max per tx
              <input className="input" value={policy.maxPerTx} onChange={(e) => setPolicy({ ...policy, maxPerTx: e.target.value })} />
            </label>
            <label className="field">
              Daily limit
              <input className="input" value={policy.dailyLimit} onChange={(e) => setPolicy({ ...policy, dailyLimit: e.target.value })} />
            </label>
          </div>
          <div className="row">
            <button className="btn sm" onClick={savePolicy} disabled={!!task}>
              Save caps
            </button>
            <button className="btn sm ghost" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="row wrap-row" style={{ gap: 8 }}>
          <div className="input-suffix" style={{ width: 160 }}>
            <input className="input" style={{ height: 30, fontSize: 13 }} placeholder="Top up" inputMode="decimal" value={topUp} onChange={(e) => setTopUp(e.target.value)} />
            <span>{t.symbol}</span>
          </div>
          <button className="btn sm" disabled={!!task || topUpUnits <= 0n || topUpUnits > shielded} onClick={fund}>
            Fund
          </button>
          <button className="btn sm ghost" onClick={() => setEditing(true)} disabled={!!task}>
            Edit caps
          </button>
          <button className="btn sm ghost" onClick={rotate} disabled={!!task}>
            New API key
          </button>
        </div>
      )}

      {newKey && (
        <div className="stack-sm">
          <div className="notice">The old key no longer works. This one is shown once.</div>
          <CodeBlock code={mcpSnippet(config, newKey)} label="mcpServers" />
          <button className="btn sm ghost" onClick={() => setNewKey(null)}>
            I saved the key
          </button>
        </div>
      )}

      {agent.logs.length > 0 && (
        <table className="log">
          <tbody>
            {agent.logs.slice(0, 5).map((l) => (
              <tr key={l.id}>
                <td>
                  <span className={`tag ${l.type === 'fund' ? 'ok' : l.type === 'private_pay' ? 'coral' : ''}`}>{TYPE_LABEL[l.type]}</span>
                </td>
                <td className="truncate" style={{ maxWidth: 160 }} title={l.to_target}>
                  {l.to_target.startsWith('0x') ? `${l.to_target.slice(0, 8)}…` : l.to_target}
                </td>
                <td>{t.format(l.amount)}</td>
                <td>
                  <TxLink hash={l.tx_hash} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </article>
  );
}
