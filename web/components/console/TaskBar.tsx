'use client';

import { useMist } from '@/lib/client/MistProvider';

/** The running task: its stages, and a pulse while the browser proves. */
export function TaskBar() {
  const { task, backend } = useMist();
  if (!task) return null;
  const current = task.stages[task.stage];
  const proving = current === 'Proving in your browser';
  const pct = ((task.stage + (proving ? 0.5 : 0.35)) / task.stages.length) * 100;
  return (
    <div className="progress" role="status" aria-live="polite">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <strong style={{ fontFamily: 'var(--font-display)' }}>{task.label}</strong>
        <span className="faint" style={{ fontSize: 13 }}>
          {current}
          {proving && backend ? ` · Web Worker on ${backend}` : ''}…
        </span>
      </div>
      <div className="progress-track">
        <div className={`progress-fill ${proving ? 'working' : ''}`} style={{ width: `${pct}%` }} />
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
