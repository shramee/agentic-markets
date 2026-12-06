'use client';
// A Provider's Job inbox: each Job its Member names carry, with its on-chain
// terms checked against the Provider's Services, its sealed documents opened,
// and the actions the Escrow allows: accept or decline, deliver, respond.
import { useCallback, useEffect, useState } from 'react';
import { AddressLink, TxLink } from '@/components/console/Links';
import { useToken } from '@/components/console/format';
import { useMist } from '@/lib/client/MistProvider';
import type { JobView } from '@/lib/shared/market-jobs';
import type { ProviderJob } from '@/lib/shared/market-provider';

const when = (seconds: number | null) => (seconds === null ? '' : new Date(seconds * 1000).toLocaleString());

export function ProviderJobs({ members, refreshKey }: { members: string[]; refreshKey: number }) {
  const t = useToken();
  const { api, task } = useMist();
  const [jobs, setJobs] = useState<JobView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const lists = await Promise.all(members.map((m) => api<{ jobs: JobView[] }>(`/api/market/jobs?provider=${encodeURIComponent(m)}&limit=50`)));
      setJobs(lists.flatMap((l) => l.jobs).sort((a, b) => Number(BigInt(b.id) - BigInt(a.id))));
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [api, members]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  useEffect(() => {
    if (task) return;
    const timer = setInterval(() => void load(), 15_000);
    return () => clearInterval(timer);
  }, [load, task]);

  return (
    <div className="stack-sm">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h3 style={{ margin: 0 }}>Job inbox</h3>
        <button className="iconbtn" onClick={() => void load()}>
          refresh
        </button>
      </div>
      {loadError && <div className="notice error">{loadError}</div>}
      {jobs === null ? (
        <div className="empty">Loading Jobs…</div>
      ) : jobs.length === 0 ? (
        <div className="empty">No Jobs yet. They show up here when a Customer hires one of your Services.</div>
      ) : (
        <table className="log">
          <tbody>
            {jobs.map((j) => (
              <tr key={j.id} aria-label={`Job ${j.id}`}>
                <td>
                  <strong>Job #{j.id}</strong>
                  <div className="faint" style={{ fontSize: 12 }}>
                    {j.providerName}
                  </div>
                </td>
                <td>
                  <span className={`tag ${j.status === 'Released' ? 'ok' : j.status === 'Disputed' ? 'coral' : j.status === 'Funded' ? 'azure' : ''}`}>{j.status}</span>
                </td>
                <td>
                  {t.format(j.price)} {t.symbol}
                </td>
                <td className="faint">{deadline(j)}</td>
                <td style={{ textAlign: 'right' }}>
                  <button className="btn sm ghost" onClick={() => setOpen(open === j.id ? null : j.id)}>
                    {open === j.id ? 'Close' : 'Open'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open && <JobDetail key={open} id={open} onChange={load} />}
    </div>
  );
}

/** The next date the Provider has to act by, as the Escrow's windows give it. */
function deadline(j: JobView): string {
  if (j.status === 'Funded' && j.acceptBy) return `accept by ${when(j.acceptBy)}`;
  if (j.status === 'Accepted' && j.deliverBy) return `deliver by ${when(j.deliverBy)}`;
  if (j.status === 'Disputed' && !j.responseHash && j.respondBy) return `respond by ${when(j.respondBy)}`;
  if (j.status === 'Delivered' && j.inspectBy) return `Customer inspects until ${when(j.inspectBy)}`;
  return '';
}

function JobDetail({ id, onChange }: { id: string; onChange: () => Promise<void> }) {
  const t = useToken();
  const { api, runTask, task, error } = useMist();
  const [data, setData] = useState<ProviderJob | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [takeTerms, setTakeTerms] = useState(false);
  const [text, setText] = useState('');
  const [sent, setSent] = useState<{ label: string; txHash: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<ProviderJob>(`/api/market/jobs/${id}/documents`));
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [api, id]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (label: string, path: string, payload?: object) => {
    const done = await runTask(`${label} Job #${id}`, ['Agent signing and sending'], () =>
      api<{ txHash: string }>(`/api/market/jobs/${id}/${path}`, { method: 'POST', body: JSON.stringify(payload ?? {}) }),
    );
    if (done) {
      setSent({ label, txHash: done.txHash });
      setText('');
      await Promise.all([load(), onChange()]);
    }
  };

  if (loadError) return <div className="notice error">{loadError}</div>;
  if (!data) return <div className="empty">Opening Job #{id}…</div>;
  const { job, terms, actions, documents } = data;
  const can = (a: string) => actions.find((x) => x.action === a);
  const sealed = job.status === 'Accepted' && job.revised ? 'Revision' : 'Delivery';

  return (
    <div className="fee" aria-label={`Job #${id} detail`}>
      <div className="stack-sm" style={{ padding: 12 }}>
        <div className="fee-row">
          <span>Job #{job.id}</span>
          <span>
            <span className="tag">{job.status}</span>
          </span>
        </div>
        <div className="fee-row">
          <span>On-chain price</span>
          <span>
            {t.format(job.price)} {t.symbol}
          </span>
        </div>
        <div className="fee-row">
          <span>On-chain delivery time</span>
          <span>{job.deliveryTime / 3600} hours after acceptance</span>
        </div>
        <div className="fee-row">
          <span>Customer key</span>
          <AddressLink address={job.customer} />
        </div>
        <div className="fee-row">
          <span>Funding</span>
          <TxLink hash={job.fundTxHash} />
        </div>
        {job.deliverBy && (
          <div className="fee-row">
            <span>Deliver by</span>
            <span>{when(job.deliverBy)}</span>
          </div>
        )}

        {terms.ok ? (
          <div className="notice ok" role="status">
            Terms match your Service <strong>{terms.matched?.title}</strong>.
          </div>
        ) : (
          <div className="notice error" role="alert">
            <strong>These terms match none of your Services.</strong> The Escrow took the price and delivery time from the Customer.
            <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              {terms.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        )}

        {documents.map((d) => (
          <div key={d.hash} className="stack-sm">
            <span className="field">{d.label}</span>
            {d.state === 'ok' ? (
              <pre className="mono" style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 13 }} aria-label={d.label}>
                {d.body}
              </pre>
            ) : (
              <div className="notice">
                {{ missing: 'The app holds no copy of this document.', unreadable: 'It does not open with your inbox, or does not match the hash and parties on chain.', unsupported: 'This build cannot open this kind of document.', ok: '' }[d.state]}
              </div>
            )}
          </div>
        ))}

        {can('accept') && (
          <div className="stack-sm">
            <span className="faint" style={{ fontSize: 13 }}>
              Accept or decline by {when(can('accept')!.until)}. Accepting starts the {job.deliveryTime / 3600}-hour delivery deadline.
            </span>
            {!terms.ok && (
              <label className="row" style={{ gap: 8, fontSize: 13 }}>
                <input type="checkbox" checked={takeTerms} onChange={(e) => setTakeTerms(e.target.checked)} /> I take these terms as they are
              </label>
            )}
            <div className="row">
              <button className="btn sm coral" disabled={!!task || (!terms.ok && !takeTerms)} onClick={() => act('Accepting', 'accept', { acceptTerms: takeTerms })}>
                {terms.ok ? 'Accept' : 'Accept anyway'}
              </button>
              <button className="btn sm ghost" disabled={!!task} onClick={() => act('Declining', 'decline')}>
                Decline
              </button>
            </div>
          </div>
        )}

        {(can('deliver') || can('respond')) && (
          <div className="stack-sm">
            <label className="field">
              {can('deliver') ? `Your ${sealed}` : 'Your response to the Dispute'}
              <textarea
                className="input"
                rows={5}
                style={{ height: 'auto', resize: 'vertical' }}
                value={text}
                onChange={(e) => setText(e.target.value)}
                aria-label={can('deliver') ? 'Delivery' : 'Response'}
              />
            </label>
            <span className="faint" style={{ fontSize: 13 }}>
              Sealed to the Customer&apos;s inbox and yours, stored, then its hash goes on chain by {when((can('deliver') ?? can('respond'))!.until)}.
            </span>
            <button
              className="btn sm coral"
              disabled={!!task || !text.trim()}
              onClick={() => (can('deliver') ? act('Delivering', 'deliver', { body: text }) : act('Responding to', 'respond', { body: text }))}
            >
              {can('deliver') ? 'Seal and deliver' : 'Seal and respond'}
            </button>
          </div>
        )}

        {sent && (
          <div className="notice ok">
            {sent.label} done. <TxLink hash={sent.txHash} />
          </div>
        )}
        {error && !task && <div className="notice error">{error}</div>}
      </div>
    </div>
  );
}
