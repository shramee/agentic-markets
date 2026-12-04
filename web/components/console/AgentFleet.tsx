'use client';

import { useCallback, useEffect, useState } from 'react';
import { isAddress, type Hex } from 'viem';
import { JOIN, SPEND, useMist } from '@/lib/client/MistProvider';
import { fromUnits, toUnits, type PublicConfig } from '@/lib/shared/config';
import { validLabel } from '@/lib/shared/names';
import { AddressLink, TxLink } from './Links';
import { useToken } from './format';

interface TxLog {
  id: number;
  type: 'fund' | 'x402' | 'private_pay' | 'transfer' | 'withdraw';
  to_target: string;
  amount: number;
  tx_hash: string;
  created_at: string;
}

interface Agent {
  id: string;
  name: string;
  ensSubname: string | null;
  device: string | null;
  path: string | null;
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
          <span className="panel-index">03</span>Agent fleet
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
  const [form, setForm] = useState({ name: '', device: '', path: '', fundAmount: '10', maxPerTx: '1', dailyLimit: '5' });
  const [created, setCreated] = useState<Agent | null>(null);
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
  if (!problem && (form.device.trim() === '') !== (form.path.trim() === '')) problem = 'A binding needs both a device name and a path.';
  if (!problem && form.name && !validLabel(form.name)) problem = 'Names are 3–32 characters: a-z, 0-9 and inner hyphens.';
  if (!problem && fund > shielded) problem = `Your treasury holds ${t.format(shielded)} ${t.symbol}.`;

  const spawn = async () => {
    const stages = ['Creating the agent wallet', ...(fund > 0n ? [...JOIN, ...SPEND, 'Logging the funding'] : [])];
    await runTask(`Spawning ${form.name}`, stages, async (step) => {
      const c = await api<Agent>('/api/agents', {
        method: 'POST',
        body: JSON.stringify({ name: form.name, device: form.device, path: form.path, maxPerTx: form.maxPerTx, dailyLimit: form.dailyLimit }),
      });
      setCreated(c);
      if (fund === 0n || !treasury) return;
      const txHash = await treasury.fundAgentWallet(c.address, fund);
      step('Logging the funding');
      await api(`/api/agents/${c.id}/fund`, { method: 'POST', body: JSON.stringify({ txHash }) });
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
            <details className="bind">
              <summary>Bind to an MCP host (optional)</summary>
              <div className="grid-2" style={{ marginTop: 10 }}>
                <label className="field">
                  Device name
                  <input className="input" value={form.device} onChange={set('device')} placeholder="my-laptop" />
                </label>
                <label className="field">
                  Agent path
                  <input className="input mono" value={form.path} onChange={set('path')} placeholder="/Users/me/research-bot" />
                </label>
              </div>
              <p className="faint" style={{ margin: '8px 0 0', fontSize: 12 }}>
                The MCP server sends its device name and path with every call; matching ones run as this agent. Unbound agents
                are created automatically the first time a new device and path connect.
              </p>
            </details>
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
              The server makes a fresh wallet. Your browser then proves one withdrawal from the treasury into it, and a relayer
              submits it, so the agent has no on-chain link to you.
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
              {created.device
                ? `The MCP server on ${created.device} at ${created.path} runs as this agent.`
                : 'Bind it to a device and path from its card, or let MCP create agents per device and path on its own.'}{' '}
              MCP needs an API key from <strong>MCP access</strong>.
            </p>
            <button className="btn block" disabled={!!task} onClick={onClose}>
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

const TYPE_LABEL: Record<TxLog['type'], string> = { fund: 'Funded', x402: 'x402', private_pay: 'Private pay', transfer: 'Transfer', withdraw: 'Withdrawn' };

function AgentCard({ agent, onChange }: { agent: Agent; onChange: () => Promise<void> }) {
  const t = useToken();
  const { config, api, runTask, treasury, task, shielded } = useMist();
  const [editing, setEditing] = useState(false);
  const [policy, setPolicy] = useState({ maxPerTx: fromUnits(agent.maxPerTx, t.decimals), dailyLimit: fromUnits(agent.dailyLimit, t.decimals) });
  const [topUp, setTopUp] = useState('');
  const [binding, setBinding] = useState<{ device: string; path: string } | null>(null);
  const [out, setOut] = useState<{ to: string; amount: string } | null>(null);
  const { address: me } = useMist();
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

  const outUnits = out ? t.parse(out.amount) ?? 0n : 0n;
  const held = t.parse(agent.balanceUsdc) ?? 0n;
  const withdrawOut = () =>
    runTask(`Withdrawing from ${agent.name}`, ['Agent wallet signing'], async () => {
      if (!out) return;
      await api(`/api/agents/${agent.id}/withdraw`, { method: 'POST', body: JSON.stringify(out) });
      setOut(null);
      await onChange();
    });

  const saveBinding = () =>
    runTask(`Binding ${agent.name}`, ['Saving binding'], async () => {
      await api(`/api/agents/${agent.id}/binding`, { method: 'PATCH', body: JSON.stringify(binding) });
      setBinding(null);
      await onChange();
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
        <span className={`tag ${agent.device ? 'azure' : ''}`}>
          <span className="dot" /> {agent.device ? 'MCP bound' : 'unbound'}
        </span>
      </header>

      {binding ? (
        <div className="stack-sm">
          <div className="grid-2">
            <label className="field">
              Device name
              <input className="input" value={binding.device} onChange={(e) => setBinding({ ...binding, device: e.target.value })} />
            </label>
            <label className="field">
              Agent path
              <input className="input mono" value={binding.path} onChange={(e) => setBinding({ ...binding, path: e.target.value })} />
            </label>
          </div>
          <div className="row">
            <button className="btn sm" onClick={saveBinding} disabled={!!task}>
              Save binding
            </button>
            <button className="btn sm ghost" onClick={() => setBinding(null)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button className="binding" onClick={() => setBinding({ device: agent.device ?? '', path: agent.path ?? '' })} title="Edit binding">
          {agent.device ? (
            <>
              <span className="faint">on</span> {agent.device} <span className="faint">at</span> <span className="mono">{agent.path}</span>
            </>
          ) : (
            <span className="faint">Not bound to a device and path. Bind…</span>
          )}
        </button>
      )}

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
          <button className="btn sm ghost" onClick={() => setOut({ to: '', amount: '' })} disabled={!!task || held === 0n}>
            Withdraw
          </button>
        </div>
      )}

      {out && (
        <div className="stack-sm">
          <span className="field">Withdraw from the agent wallet</span>
          <div className="input-suffix">
            <input className="input mono" placeholder="0x… recipient" value={out.to} onChange={(e) => setOut({ ...out, to: e.target.value.trim() })} aria-label={`Withdraw ${agent.name} to`} />
            <span>
              <button className="iconbtn" onClick={() => me && setOut({ ...out, to: me })} disabled={!me}>
                my wallet
              </button>
            </span>
          </div>
          <div className="input-suffix">
            <input className="input" inputMode="decimal" placeholder="Amount" value={out.amount} onChange={(e) => setOut({ ...out, amount: e.target.value })} aria-label={`Withdraw ${agent.name} amount`} />
            <span>
              <button className="iconbtn" onClick={() => setOut({ ...out, amount: agent.balanceUsdc })}>
                max
              </button>
            </span>
          </div>
          <div className="row">
            <button className="btn sm" onClick={withdrawOut} disabled={!!task || !isAddress(out.to) || outUnits <= 0n || outUnits > held}>
              Withdraw {outUnits > 0n ? `${t.format(outUnits)} ${t.symbol}` : ''}
            </button>
            <button className="btn sm ghost" onClick={() => setOut(null)}>
              Cancel
            </button>
          </div>
          <span className="faint" style={{ fontSize: 12 }}>
            A transfer from the agent&apos;s own wallet, signed by its key. Caps limit the agent, not you.
          </span>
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
