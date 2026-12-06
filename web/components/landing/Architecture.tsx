'use client';

import { useState } from 'react';

interface Step {
  id: string;
  title: string;
  sub: string;
  hop?: string;
  detail: string;
  chain: string;
  zk?: boolean;
}

const STEPS: Step[] = [
  {
    id: 'wallet',
    title: 'Main wallet',
    sub: 'Your EOA',
    chain: 'Hedera · 296',
    detail:
      'Your everyday wallet. It signs once to derive your MIST identity and pays into the treasury. It never touches an agent wallet.',
  },
  {
    id: 'treasury',
    title: 'MIST treasury',
    sub: '@mistcash/sdk',
    hop: 'Hop 1 · Shield',
    chain: 'Hedera · 296',
    detail:
      'Deposits become private notes in the MIST Chamber. Only your browser holds their openings. The chain sees a deposit, not who it later pays.',
  },
  {
    id: 'zk',
    title: '1× ZK spend',
    sub: 'Proved in browser',
    hop: 'Hop 2 · Fund',
    chain: 'Web Worker · WebGPU',
    zk: true,
    detail:
      'One zero-knowledge proof withdraws from the treasury to a fresh agent wallet, and a relayer submits it. Nothing on chain ties the agent wallet to your deposit or your address.',
  },
  {
    id: 'agent',
    title: 'Agent wallet',
    sub: '<name>.eth subname',
    chain: '296 · ENS on Sepolia',
    detail:
      'An ephemeral wallet with its own ENSv2 subname. `addr` points at the wallet and `mist.receive` lets anyone pay it privately.',
  },
  {
    id: 'mcp',
    title: 'MCP server',
    sub: 'Spend caps',
    hop: 'Hop 3 · Spend',
    chain: 'Your agent runtime',
    detail:
      'Claude, OpenCode or any MCP client gets four tools behind one API key. The server checks per-transaction and daily caps before the agent wallet key signs.',
  },
  {
    id: 'out',
    title: 'x402 APIs',
    sub: '+ private .eth pay',
    chain: 'Hedera · 296',
    detail:
      'Paid APIs answer HTTP 402. The agent wallet pays with a plain USDC transfer and retries. To pay a .eth name, it routes the payment through MIST so the chain shows no recipient.',
  },
];

const W = 160;
const GAP = 24;
const H = 112;
const Y = 64;

export function Architecture() {
  const [active, setActive] = useState('zk');
  const step = STEPS.find((s) => s.id === active)!;

  return (
    <div className="arch">
      <svg viewBox={`0 0 ${STEPS.length * (W + GAP) - GAP + 2} 220`} role="list" aria-label="Architecture flow">
        <defs>
          <marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto">
            <path d="M0,0 L8,4 L0,8 z" fill="rgba(233,237,247,0.5)" />
          </marker>
        </defs>
        {STEPS.map((s, i) => {
          const x = 1 + i * (W + GAP);
          const on = s.id === active;
          return (
            <g
              key={s.id}
              role="listitem"
              tabIndex={0}
              className="arch-node"
              onClick={() => setActive(s.id)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && setActive(s.id)}
              aria-pressed={on}
            >
              {s.hop && (
                <text x={x} y={Y - 16} className="arch-hop">
                  {s.hop}
                </text>
              )}
              <rect
                x={x}
                y={Y}
                width={W}
                height={H}
                fill={on ? (s.zk ? '#fe8192' : '#0046de') : '#010511'}
                stroke={s.zk ? '#fe8192' : on ? '#2a66ff' : 'rgba(233,237,247,0.22)'}
                strokeWidth={1}
                strokeDasharray={s.zk && !on ? '4 3' : undefined}
              />
              <text x={x + 14} y={Y + 34} className="arch-title" fill={on && s.zk ? '#010511' : '#e9edf7'}>
                {s.title}
              </text>
              <text x={x + 14} y={Y + 56} className="arch-sub" fill={on && s.zk ? '#010511' : on ? '#dbe5ff' : '#a3adc6'}>
                {s.sub}
              </text>
              <text x={x + 14} y={Y + H - 14} className="arch-chain" fill={on && s.zk ? '#010511' : on ? '#dbe5ff' : '#66718d'}>
                {s.chain.length > 24 ? s.chain.slice(0, 23) + '…' : s.chain}
              </text>
              {i < STEPS.length - 1 && (
                <line
                  x1={x + W + 2}
                  y1={Y + H / 2}
                  x2={x + W + GAP - 2}
                  y2={Y + H / 2}
                  stroke="rgba(233,237,247,0.5)"
                  strokeWidth={1}
                  markerEnd="url(#arrow)"
                />
              )}
            </g>
          );
        })}
        <line x1={1} y1={200} x2={2 * (W + GAP) - GAP + 1} y2={200} stroke="rgba(233,237,247,0.22)" />
        <text x={1} y={216} className="arch-chain" fill="#66718d">
          Public: your address and deposit
        </text>
        <line x1={2 * (W + GAP) + 1} y1={200} x2={3 * (W + GAP) - GAP + 1} y2={200} stroke="#fe8192" />
        <text x={2 * (W + GAP) + 1} y={216} className="arch-chain" fill="#fe8192">
          The link breaks here
        </text>
        <line x1={3 * (W + GAP) + 1} y1={200} x2={STEPS.length * (W + GAP) - GAP + 1} y2={200} stroke="rgba(233,237,247,0.22)" />
        <text x={3 * (W + GAP) + 1} y={216} className="arch-chain" fill="#66718d">
          Public: an agent wallet with no visible owner
        </text>
      </svg>

      <div className="arch-detail">
        <div>
          <span className="eyebrow">{step.hop ?? 'Step'}</span>
          <h3>{step.title}</h3>
          <p className="muted">{step.detail}</p>
        </div>
        <div className="arch-callout">
          <span className="tag coral">
            <span className="dot" /> Why ZK runs only at the boundary
          </span>
          <p>
            The proof runs when money crosses the boundary: funding an agent wallet, or sweeping its private inbox. After that, each x402 call is a plain USDC transfer
            from the agent wallet itself. There is no proof per request, so each call costs a fraction of a cent on Hedera.
          </p>
        </div>
      </div>
    </div>
  );
}
