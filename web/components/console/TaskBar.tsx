'use client';

import { useMist } from '@/lib/client/MistProvider';
import { short } from './format';

/** The running task: its stages, what the wallet is doing, and a pulse while the browser proves. */
export function TaskBar() {
  const { task, backend, wallet } = useMist();
  if (!task) return null;
  const current = task.stages[task.stage];
  const proving = current === 'Proving in your browser';
  const pct = ((task.stage + (proving ? 0.5 : 0.35)) / task.stages.length) * 100;
  const detail =
    wallet?.kind === 'switching'
      ? 'Approve the network switch in your wallet'
      : wallet?.kind === 'confirm'
        ? 'Confirm the transaction in your wallet'
        : wallet?.kind === 'mining'
          ? `Waiting for ${short(wallet.hash, 6)} to confirm`
          : proving && backend
            ? `Web Worker on ${backend}`
            : null;
  return (
    <div className="progress" role="status" aria-live="polite">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <strong style={{ fontFamily: 'var(--font-display)' }}>{task.label}</strong>
        <span className={wallet?.kind === 'confirm' || wallet?.kind === 'switching' ? 'wallet-ask' : 'faint'} style={{ fontSize: 13 }}>
          {current}
          {detail ? ` · ${detail}` : ''}…
        </span>
      </div>
      <div className="progress-track">
        <div className={`progress-fill ${proving || wallet ? 'working' : ''}`} style={{ width: `${pct}%` }} />
      </div>
      <div className="steps">
        {task.stages.map((s, i) => (
          <span key={s} className={i < task.stage ? 'done' : i === task.stage ? 'active' : ''}>
            {s}
          </span>
        ))}
      </div>
    </div>
  );
}
