'use client';
// A Provider's Job inbox: each Job its Member names carry, with its on-chain
// terms checked against the Provider's Services, its sealed documents opened,
// and the actions the Escrow allows: accept or decline, deliver, respond.
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AddressLink, TxLink } from '@/components/console/Links';
import { useToken } from '@/components/console/format';
import { sectionHref } from '@/components/console/sections';
import { useAgents } from '@/components/console/useAgents';
import { useMist } from '@/lib/client/MistProvider';
import { gasLow } from '@/lib/client/overview';
import { documentStore, humanProvider, humanSigner } from '@/lib/client/provider';
import type { ServiceView } from '@/lib/shared/market';
import type { JobView } from '@/lib/shared/market-jobs';
import type { ProviderJob } from '@/lib/shared/market-provider';

const when = (seconds: number | null) => (seconds === null ? '' : new Date(seconds * 1000).toLocaleString());

export function ProviderJobs({ members, services, refreshKey, onSettled }: { members: string[]; services: ServiceView[]; refreshKey: number; onSettled: () => void }) {
  const t = useToken();
  const { api, task, memberName } = useMist();
  const [jobs, setJobs] = useState<JobView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // `?pjob=<Job id>` opens that Job on arrival.
  const [open, setOpen] = useState<string | null>(useSearchParams().get('pjob'));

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
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="iconbtn" onClick={() => void load()}>
          refresh
        </button>
      </div>
      {loadError && <div className="notice error">{loadError}</div>}
      {jobs === null ? (
        <div className="empty">Loading Jobs…</div>
      ) : jobs.length === 0 ? (
        <div className="empty">
          No Jobs yet.
          <Link className="btn sm coral" href={sectionHref('offer', { new: '1' })}>
            List a Service
          </Link>
        </div>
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
      {open && jobs && <JobDetail key={open} id={open} human={jobs?.find((j) => j.id === open)?.providerName === memberName && !!memberName} services={services} onChange={async () => (await load(), onSettled())} />}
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

function JobDetail({ id, human, services, onChange }: { id: string; human: boolean; services: ServiceView[]; onChange: () => Promise<void> }) {
  const t = useToken();
  const { api, runTask, task, error, config, publicClient, memberName, memberSigner } = useMist();
  const [data, setData] = useState<ProviderJob | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [takeTerms, setTakeTerms] = useState(false);
  const [text, setText] = useState('');
  const [sent, setSent] = useState<{ label: string; txHash: string } | null>(null);

  // A human Provider's Member key signs in this browser; an Agent's key stays on the server.
  const mine = useMemo(
    () =>
      human
        ? humanProvider({
            signer: humanSigner({ config, pub: publicClient, ...memberSigner() }),
            store: documentStore(),
            pub: publicClient,
            jobOf: async (jobId) => (await api<{ job: JobView }>(`/api/market/jobs/${jobId}`)).job,
            services: () => services.filter((s) => s.provider === memberName),
            format: (units) => `${t.format(units)} ${t.symbol}`,
          })
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [human, config, publicClient, api, services, memberName],
  );

  const load = useCallback(async () => {
    try {
      setData(mine ? await mine.view(id) : await api<ProviderJob>(`/api/market/jobs/${id}/documents`));
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [api, id, mine]);

  useEffect(() => {
    void load();
  }, [load]);

  const send = (path: string, payload: { acceptTerms?: boolean; body?: string }): Promise<{ txHash: string }> => {
    if (!mine) return api<{ txHash: string }>(`/api/market/jobs/${id}/${path}`, { method: 'POST', body: JSON.stringify(payload) });
    if (path === 'accept') return mine.accept(id, !!payload.acceptTerms);
    if (path === 'decline') return mine.decline(id);
    if (path === 'deliver') return mine.deliver(id, payload.body);
    return mine.respond(id, payload.body);
  };

  const act = async (label: string, path: string, payload: { acceptTerms?: boolean; body?: string } = {}) => {
    const done = await runTask(`${label} Job #${id}`, [mine ? 'Member key signing and sending' : 'Agent wallet signing and sending'], () => send(path, payload));
    if (done) {
      setSent({ label, txHash: done.txHash });
      setText('');
      await Promise.all([load(), onChange()]);
    }
  };

  // An agent wallet signs its own Job steps and pays their gas from its HBAR: with too little, the steps wait for a top-up.
  const { agents } = useAgents();
  const wallet = human ? undefined : agents?.find((a) => a.ensSubname === data?.job.providerName);
  const noGas = !!wallet && gasLow(wallet, config.agentGas);
  const topUp = wallet && noGas && (
    <>
      <span className="why">Needs {config.nativeSymbol} gas</span>
      <Link className="btn sm" href={sectionHref('wallets', { topup: wallet.id })}>
        Top up gas for {wallet.ensSubname}
      </Link>
    </>
  );
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (data) box.current?.scrollIntoView({ block: 'nearest' });
  }, [data]);

  if (loadError) return <div className="notice error">{loadError}</div>;
  if (!data) return <div className="empty">Opening Job #{id}…</div>;
  const { job, terms, actions, documents } = data;
  const can = (a: string) => actions.find((x) => x.action === a);
  const sealed = job.status === 'Accepted' && job.revised ? 'Revision' : 'Delivery';

  return (
    <div className="fee" aria-label={`Job #${id} detail`} ref={box}>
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
                {{ missing: 'The app holds no copy of this document.', unreadable: 'It does not open with your inbox, or does not match the hash and parties on chain.', ok: '' }[d.state]}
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
            <div className="blocked">
              <button className="btn sm coral" disabled={!!task || noGas || (!terms.ok && !takeTerms)} onClick={() => act('Accepting', 'accept', { acceptTerms: takeTerms })}>
                {terms.ok ? 'Accept' : 'Accept anyway'}
              </button>
              <button className="btn sm ghost" disabled={!!task || noGas} onClick={() => act('Declining', 'decline')}>
                Decline
              </button>
              {topUp ?? (!terms.ok && !takeTerms && <span className="why">Needs you to take these terms</span>)}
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
            <div className="blocked">
              <button
                className="btn sm coral"
                disabled={!!task || noGas || !text.trim()}
                onClick={() => (can('deliver') ? act('Delivering', 'deliver', { body: text }) : act('Responding to', 'respond', { body: text }))}
              >
                {can('deliver') ? 'Seal and deliver' : 'Seal and respond'}
              </button>
              {topUp ?? (!text.trim() && <span className="why">Needs {can('deliver') ? `your ${sealed}` : 'your response'}</span>)}
            </div>
          </div>
        )}

        {sent && (
          <div className="notice ok">
            {sent.label} done. <TxLink hash={sent.txHash} />
          </div>
        )}
      </div>
    </div>
  );
}
