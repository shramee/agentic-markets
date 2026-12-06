'use client';

import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { isAddress, type Hex } from 'viem';
import { JOIN, SPEND, useMist } from '@/lib/client/MistProvider';
import { gasLow } from '@/lib/client/overview';
import { fromUnits, toUnits, type PublicConfig } from '@/lib/shared/config';
import { validLabel } from '@/lib/shared/names';
import { LogRow, type TxLog } from './AgentLog';
import { AddressLink, TxLink } from './Links';
import { useToken } from './format';
import { RelayFee, useRelayQuote } from './RelayFee';

export interface Agent {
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



/** The button that opens the Create agent wallet dialog. `?create=1` opens it on arrival, and closing it drops that parameter. */
export function CreateAgentWallet({ className = 'btn sm coral', label = '+ Create agent wallet', autoOpen = false, onClose }: { className?: string; label?: string; autoOpen?: boolean; onClose?: () => void }) {
  const { task } = useMist();
  const [open, setOpen] = useState(autoOpen);
  return (
    <>
      <button className={className} onClick={() => setOpen(true)} disabled={!!task}>
        {label}
      </button>
      {open && (
        <SpawnModal
          onClose={() => {
            setOpen(false);
            if (autoOpen) window.history.replaceState(window.history.state, '', '/app?section=wallets');
            onClose?.();
          }}
        />
      )}
    </>
  );
}

export function AgentFleet() {
  const { api, consoleKey, task } = useMist();
  const params = useSearchParams();
  const [agents, setAgents] = useState<Agent[] | null>(null);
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

  // Agent wallets spend on their own (MCP), so keep balances fresh while idle.
  useEffect(() => {
    if (task) return;
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, [load, task]);

  return (
    <section className="panel fleet">
      <div className="panel-head">
        <h2>Agent wallets</h2>
        <div className="row" style={{ gap: 8 }}>
          <button className="iconbtn" onClick={() => void load()}>
            refresh
          </button>
          <CreateAgentWallet autoOpen={params.get('create') === '1'} onClose={() => void load()} />
        </div>
      </div>
      <div className="panel-body">
        {loadError && <div className="notice error">{loadError}</div>}
        {agents === null ? (
          <div className="empty">Loading agent wallets…</div>
        ) : agents.length === 0 ? (
          <div className="empty">
            No agent wallets yet.
            <CreateAgentWallet className="btn coral" label="Create agent wallet" onClose={() => void load()} />
          </div>
        ) : (
          <div className="agents">
            {agents.map((a) => (
              <AgentCard key={a.id} agent={a} onChange={load} topUpOpen={params.get('topup') === a.id} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function SpawnModal({ onClose }: { onClose: () => void }) {
  const t = useToken();
  const { config, shielded, runTask, treasury, api, task, error, quote, address } = useMist();
  const [form, setForm] = useState({ name: '', device: '', path: '', fundAmount: '10', gas: config.agentGas, maxPerTx: '1', dailyLimit: '5' });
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
  const gas = /^\d+(\.\d+)?$/.test(form.gas) ? form.gas : null;
  if (!problem && gas === null) problem = `Gas looks like 2 or 0.5 ${config.nativeSymbol}.`;
  const funding = fund > 0n || Number(gas ?? 0) > 0;
  // The fee does not depend on who receives: preview it before the agent exists.
  const fee = useRelayQuote(funding && treasury && address ? { recipient: address, gas: gas ?? '0' } : null);
  const maxIn = fee.quote ? BigInt(fee.quote.terms.swapToFeeAmount) : 0n;
  if (!problem && fund + maxIn > shielded) problem = `Needs ${t.format(fund + maxIn)} ${t.symbol} shielded with the relay fee, holds ${t.format(shielded)}`;

  const spawn = async () => {
    const stages = ['Creating the agent wallet', ...(funding ? ['Quoting the relay', ...JOIN, ...SPEND, 'Logging the funding'] : [])];
    await runTask(`Creating ${form.name}`, stages, async (step) => {
      const c = await api<Agent>('/api/agents', {
        method: 'POST',
        body: JSON.stringify({ name: form.name, device: form.device, path: form.path, maxPerTx: form.maxPerTx, dailyLimit: form.dailyLimit }),
      });
      setCreated(c);
      if (!funding || !treasury) return;
      step('Quoting the relay');
      const txHash = await treasury.fundAgentWallet(c.address, fund, await quote({ recipient: c.address, gas: gas ?? '0' }));
      step('Logging the funding');
      await api(`/api/agents/${c.id}/fund`, { method: 'POST', body: JSON.stringify({ txHash }) });
      setFunded(txHash);
    });
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Create agent wallet">
      <div className="modal">
        <div className="panel-head">
          <h2>{created ? 'Agent wallet ready' : 'Create agent wallet'}</h2>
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
                The MCP server sends its device name and path with every call; matching ones run as this agent wallet. Unbound agent
                wallets are created automatically the first time a new device and path connect.
              </p>
            </details>
            <div className="grid-2">
              <label className="field">
                Fund from treasury
                <div className="input-suffix">
                  <input className="input" inputMode="decimal" value={form.fundAmount} onChange={set('fundAmount')} />
                  <span>{t.symbol}</span>
                </div>
              </label>
              <label className="field">
                Gas for its own transactions
                <div className="input-suffix">
                  <input className="input" inputMode="decimal" value={form.gas} onChange={set('gas')} />
                  <span>{config.nativeSymbol}</span>
                </div>
              </label>
            </div>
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
            {funding && <RelayFee {...fee} recipientLabel="the agent wallet" />}
            <p className="faint" style={{ margin: 0, fontSize: 13 }}>
              The server makes a fresh wallet. Your browser then proves one withdrawal from the treasury into it, and a relayer
              submits it, so the agent wallet has no on-chain link to you. The same withdrawal pays the relayer and buys it its
              gas on Uniswap.
            </p>
            <button className="btn coral block" disabled={!!task || !form.name || !!problem} onClick={spawn}>
              Create and fund {fund > 0n ? `${fromUnits(fund, t.decimals)} ${t.symbol}` : ''}
            </button>
            {(!form.name || problem) && <span className="why">{form.name ? problem : 'Needs a name'}</span>}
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
                ? `The MCP server on ${created.device} at ${created.path} runs as this agent wallet.`
                : 'Bind it to a device and path from its card, or let MCP create agent wallets per device and path on its own.'}{' '}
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

function AgentCard({ agent, onChange, topUpOpen = false }: { agent: Agent; onChange: () => Promise<void>; topUpOpen?: boolean }) {
  const t = useToken();
  const { config, api, runTask, treasury, task, shielded } = useMist();
  const [editing, setEditing] = useState(false);
  const [policy, setPolicy] = useState({ maxPerTx: fromUnits(agent.maxPerTx, t.decimals), dailyLimit: fromUnits(agent.dailyLimit, t.decimals) });
  // An agent wallet low on gas gets AGENT_GAS by default. `?topup=<id>` opens the top-up on arrival.
  const gasDefault = gasLow(agent, config.agentGas) ? config.agentGas : '0';
  const [topUp, setTopUp] = useState<{ amount: string; gas: string } | null>(topUpOpen ? { amount: '', gas: gasDefault } : null);
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (topUpOpen) card.current?.scrollIntoView({ block: 'center' });
  }, [topUpOpen]);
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

  let topUpUnits = 0n;
  try {
    topUpUnits = toUnits(topUp?.amount || '0', t.decimals);
  } catch {}
  const topUpGas = topUp && /^\d+(\.\d+)?$/.test(topUp.gas) ? topUp.gas : null;
  const topUpWanted = topUpUnits > 0n || Number(topUpGas ?? 0) > 0;
  const fee = useRelayQuote(treasury && topUpWanted ? { recipient: agent.address, gas: topUpGas ?? '0' } : null);
  const topUpMaxIn = fee.quote ? BigInt(fee.quote.terms.swapToFeeAmount) : 0n;

  const fund = async () => {
    await runTask(`Topping up ${agent.name}`, [...JOIN, ...SPEND, 'Logging the funding'], async (step) => {
      if (!treasury || !fee.quote) throw new Error('Unlock your MIST identity first.');
      const txHash = await treasury.fundAgentWallet(agent.address, topUpUnits, fee.quote);
      step('Logging the funding');
      await api(`/api/agents/${agent.id}/fund`, { method: 'POST', body: JSON.stringify({ txHash }) });
      setTopUp(null);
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

  return (
    <article className="agent" ref={card}>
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
          <button className="btn sm" disabled={!!task || !treasury} onClick={() => setTopUp(topUp ? null : { amount: '', gas: gasDefault })}>
            Top up
          </button>
          <button className="btn sm ghost" onClick={() => setEditing(true)} disabled={!!task}>
            Edit caps
          </button>
          <button className="btn sm ghost" onClick={() => setOut({ to: '', amount: '' })} disabled={!!task || held === 0n}>
            Withdraw
          </button>
          {held === 0n && <span className="why">No {t.symbol} held</span>}
        </div>
      )}

      {topUp && (
        <div className="stack-sm">
          <div className="grid-2">
            <label className="field">
              From treasury
              <div className="input-suffix">
                <input className="input" inputMode="decimal" placeholder="0" value={topUp.amount} onChange={(e) => setTopUp({ ...topUp, amount: e.target.value })} autoFocus />
                <span>{t.symbol}</span>
              </div>
            </label>
            <label className="field">
              Gas
              <div className="input-suffix">
                <input className="input" inputMode="decimal" value={topUp.gas} onChange={(e) => setTopUp({ ...topUp, gas: e.target.value })} />
                <span>{config.nativeSymbol}</span>
              </div>
            </label>
          </div>
          {topUpWanted && <RelayFee {...fee} recipientLabel="the agent wallet" />}
          <div className="row">
            <button className="btn sm" disabled={!!task || !topUpWanted || !fee.quote || topUpUnits + topUpMaxIn > shielded} onClick={fund}>
              Fund {topUpUnits > 0n ? `${t.format(topUpUnits)} ${t.symbol}` : ''}
              {topUpUnits > 0n && Number(topUpGas ?? 0) > 0 ? ' + ' : ''}
              {Number(topUpGas ?? 0) > 0 ? `${topUpGas} ${config.nativeSymbol}` : ''}
            </button>
            {!topUpWanted ? (
              <span className="why">Needs an amount or gas</span>
            ) : (
              topUpUnits + topUpMaxIn > shielded && <span className="why">Needs {t.format(topUpUnits + topUpMaxIn)} {t.symbol} shielded with the relay fee</span>
            )}
            <button className="btn sm ghost" onClick={() => setTopUp(null)}>
              Cancel
            </button>
          </div>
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
            {!isAddress(out.to) ? (
              <span className="why">Needs a 0x recipient</span>
            ) : outUnits <= 0n ? (
              <span className="why">Needs an amount</span>
            ) : (
              outUnits > held && <span className="why">Wallet holds {t.format(held)} {t.symbol}</span>
            )}
          </div>
          <span className="faint" style={{ fontSize: 12 }}>
            A transfer from the agent wallet, signed by its key. Caps limit the agent wallet, not you.
          </span>
        </div>
      )}

      {agent.logs.length > 0 && (
        <table className="log">
          <tbody>
            {agent.logs.slice(0, 5).map((l) => (
              <LogRow key={l.id} log={l} />
            ))}
          </tbody>
        </table>
      )}
    </article>
  );
}
