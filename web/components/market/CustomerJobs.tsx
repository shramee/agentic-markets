'use client';
// The Customer's Jobs, found through the Treasury's one-time Customer keys.
// Each Job opens to its brief and Delivery, and the actions the Escrow's
// windows allow: accept, request a Revision, open a Dispute, reclaim and
// Review. Each action is sent by the Job's own Customer key.
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AddressLink, TxLink } from '@/components/console/Links';
import { native, useToken } from '@/components/console/format';
import { sectionHref } from '@/components/console/sections';
import { useMist } from '@/lib/client/MistProvider';
import {
  ACTION_STAGES,
  acceptDelivery,
  customerJobs,
  openDispute,
  readJobDocuments,
  reclaim,
  requestRevision,
  review,
  type ActionContext,
  type CustomerJob,
  type CustomerJobs as Loaded,
  type JobDocuments,
} from '@/lib/client/jobs';
import { MAX_NOTE_BYTES, customerStanding, type CustomerAction } from '@/lib/shared/market-escrow';
import type { JobStatus, JobView } from '@/lib/shared/market-jobs';

const when = (t: number) => new Date(t * 1000).toLocaleString();

/** What an action can change on a Job: its status, or its Review. */
const stateOf = (job?: JobView) => `${job?.status}:${job?.review?.score ?? 0}`;

const STATUS_TAG: Record<JobStatus, string> = {
  Funded: 'azure',
  Accepted: 'azure',
  Delivered: 'coral',
  Disputed: 'coral',
  Released: 'ok',
  Ruled: 'ok',
  Declined: '',
  Refunded: '',
};

export function CustomerJobs() {
  const t = useToken();
  const { config, publicClient, customerKey, keyStore, api, task } = useMist();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState<bigint | null>(null);
  // A Job an action just changed: the index catches up a moment after the transaction.
  const [watch, setWatch] = useState<{ id: bigint; from: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setLoaded(await customerJobs(config, publicClient, customerKey, api, keyStore));
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [config, publicClient, customerKey, keyStore, api]);

  // Read on mount and whenever a dashboard task ends: a hire adds a Job and an action changes one.
  useEffect(() => {
    if (!task) void load();
  }, [task, load]);

  useEffect(() => {
    if (!watch || task) return;
    let tries = 0;
    const timer = setInterval(async () => {
      const fresh = await customerJobs(config, publicClient, customerKey, api, keyStore).catch(() => null);
      if (fresh) setLoaded(fresh);
      if ((fresh && stateOf(fresh.jobs.find((j) => j.id === watch.id)?.job) !== watch.from) || ++tries >= 8) setWatch(null);
    }, 5_000);
    return () => clearInterval(timer);
  }, [watch, task, config, publicClient, customerKey, keyStore, api]);

  // `?job=<Job id>` opens that Job once the list has loaded.
  const wanted = useSearchParams().get('job');
  const opening = useRef<string | null>(null);
  useEffect(() => {
    if (!wanted || !loaded || opening.current === wanted) return;
    opening.current = wanted;
    const j = loaded.jobs.find((x) => x.id.toString() === wanted);
    if (j) setOpen(j.id);
  }, [wanted, loaded]);

  const opened = loaded?.jobs.find((j) => j.id === open) ?? null;
  return (
    <section className="panel jobs" aria-label="Jobs you hired">
      <div className="panel-head">
        <h2>Jobs you hired</h2>
        <button className="btn ghost sm" disabled={!!task} onClick={() => void load()}>
          Refresh
        </button>
      </div>
      <div className="panel-body">
        {loadError && <div className="notice error">{loadError}</div>}
        {!loaded ? (
          <div className="empty">Reading your Jobs from the Escrow…</div>
        ) : loaded.jobs.length === 0 ? (
          <div className="empty">
            No Jobs yet.
            <Link className="btn coral" href={sectionHref('hire')}>
              Hire a Service
            </Link>
          </div>
        ) : (
          <table className="log">
            <tbody>
              {loaded.jobs.map((j) => {
                const standing = customerStanding(j.job, loaded.now);
                return (
                  <tr key={j.id.toString()}>
                    <td>
                      <strong>Job #{j.id.toString()}</strong>
                      <div className="faint" style={{ fontSize: 12 }}>
                        Customer key #{j.key.index}
                      </div>
                    </td>
                    <td>
                      {j.job.providerName ?? <AddressLink address={j.job.provider} />}
                    </td>
                    <td>
                      {t.format(BigInt(j.job.price))} {t.symbol}
                    </td>
                    <td>
                      <span className={`tag ${STATUS_TAG[j.job.status]}`}>{j.job.status}</span>
                      <div className="faint" style={{ fontSize: 12 }}>
                        {standing.actions.length > 0 && standing.actions[0] !== 'review' ? 'Your move' : standing.waiting ? `${standing.waiting.what} until ${when(standing.waiting.until)}` : (standing.notice ?? '')}
                      </div>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button className="btn sm coral" onClick={() => setOpen(j.id)}>
                        Open
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {opened && loaded && <JobModal c={opened} loaded={loaded} onSent={() => setWatch({ id: opened.id, from: stateOf(opened.job) })} onClose={() => setOpen(null)} />}
    </section>
  );
}

type Form = null | 'revise' | 'dispute' | 'review';

function JobModal({ c, loaded, onSent, onClose }: { c: CustomerJob; loaded: Loaded; onSent: () => void; onClose: () => void }) {
  const t = useToken();
  const { config, publicClient, api, runTask, task, error } = useMist();
  const [docs, setDocs] = useState<JobDocuments | null>(null);
  const [docsError, setDocsError] = useState<string | null>(null);
  const [form, setForm] = useState<Form>(null);
  const [text, setText] = useState('');
  const [score, setScore] = useState(5);
  const [done, setDone] = useState<{ label: string; tx: string } | null>(null);

  const { job } = c;
  // The windows run on chain time, so read it when the Job opens and after each reload, not from the list's load.
  const [now, setNow] = useState(loaded.now);
  useEffect(() => {
    setNow(loaded.now);
    let live = true;
    publicClient.getBlock().then(
      (b) => live && setNow(Number(b.timestamp)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [publicClient, loaded]);
  const standing = useMemo(() => customerStanding(job, now), [job, now]);

  // The documents change with the Job: a Revision brings a new Delivery.
  const stamp = `${job.status}:${job.deliveryHash}:${job.revisionHash}:${job.disputeHash}`;
  useEffect(() => {
    let live = true;
    readJobDocuments(api, c).then(
      (d) => live && (setDocs(d), setDocsError(null)),
      (e: Error) => live && setDocsError(e.message),
    );
    return () => {
      live = false;
    };
    // `c` changes identity on every reload; the Job's state is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, c.id, stamp]);

  const ctxFor = (step: (s: string) => void): ActionContext => ({
    config,
    pub: publicClient,
    step,
    store: (request) => api('/api/market/documents', { method: 'POST', body: JSON.stringify(request) }),
  });

  const run = async (label: string, stages: string[], fn: (ctx: ActionContext) => Promise<`0x${string}`>) => {
    const tx = await runTask(`${label} on Job #${c.id}`, stages, (step) => fn(ctxFor(step)));
    if (tx) {
      setDone({ label, tx });
      onSent();
      setForm(null);
      setText('');
    }
  };

  const noGas = c.native === 0n;
  const can = (a: CustomerAction) => standing.actions.includes(a);
  const noteBytes = new TextEncoder().encode(text).length;
  const refundOnKey = (job.status === 'Refunded' || job.status === 'Declined' || (job.status === 'Ruled' && !!job.customerBps)) && c.usdc > 0n;

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={`Job ${c.id}`}>
      <div className="modal">
        <div className="panel-head">
          <h2>
            Job #{c.id.toString()} <span className={`tag ${STATUS_TAG[job.status]}`}>{job.status}</span>
          </h2>
          {!task && (
            <button className="iconbtn" onClick={onClose}>
              close
            </button>
          )}
        </div>
        <div className="panel-body">
          <div className="fee" aria-label="Job terms">
            <Row label="Provider">
              <span className="row" style={{ gap: 6 }}>
                {job.providerName && <span>{job.providerName}</span>}
                <AddressLink address={job.provider} />
              </span>
            </Row>
            <Row label="Price">
              {t.format(BigInt(job.price))} {t.symbol}
            </Row>
            <Row label="Customer key">
              <span className="row" style={{ gap: 6 }}>
                <span className="faint">#{c.key.index}</span> <AddressLink address={c.key.account.address} />
              </span>
            </Row>
            <Row label="Key gas">
              {native(c.native)} {config.nativeSymbol}
            </Row>
            {standing.waiting && (
              <Row label={standing.waiting.what}>until {when(standing.waiting.until)}</Row>
            )}
            {job.status === 'Ruled' && job.customerBps !== null && <Row label="Ruling">{job.customerBps / 100}% of the price to you</Row>}
            {job.review && (
              <Row label="Your Review">
                {job.review.score} / 5{job.review.note && `: ${job.review.note}`}
              </Row>
            )}
          </div>

          {refundOnKey && (
            <div className="notice">
              {t.format(c.usdc)} {t.symbol} is on this Customer key, ready to shield back into your Treasury.
            </div>
          )}
          {docsError && <div className="notice error">{docsError}</div>}
          {docs?.bodies.brief && <Doc title="Your brief" body={docs.bodies.brief} />}
          {docs?.bodies.revision && <Doc title="Your Revision note" body={docs.bodies.revision} />}
          {job.deliveryHash &&
            (docs ? (
              docs.bodies.delivery ? (
                <Doc title="Delivery" body={docs.bodies.delivery} />
              ) : docs.problems.delivery === 'unreadable' ? (
                <div className="notice error">The stored Delivery does not match the hash on chain, or is not sealed to this Customer key.</div>
              ) : (
                <div className="notice error">The Delivery is not stored in the app: its hash is on chain, but the document is missing.</div>
              )
            ) : (
              <div className="faint">Opening the Delivery…</div>
            ))}
          {docs?.bodies.dispute && <Doc title="Your Dispute statement" body={docs.bodies.dispute} />}

          {done && (
            <div className="notice ok">
              {done.label} sent: <TxLink hash={done.tx} />
            </div>
          )}
          {standing.notice && <div className="notice">{standing.notice}</div>}
          {error && !task && <div className="notice error">{error}</div>}

          {form === null && standing.actions.length > 0 && (
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              {can('accept') && (
                <button className="btn coral" disabled={!!task || noGas} onClick={() => run('Accept', [ACTION_STAGES.send], (ctx) => acceptDelivery(ctx, c))}>
                  Accept the Delivery
                </button>
              )}
              {can('revise') && (
                <button className="btn" disabled={!!task || noGas} onClick={() => setForm('revise')}>
                  Request a Revision
                </button>
              )}
              {can('dispute') && (
                <button className="btn ghost" disabled={!!task || noGas} onClick={() => setForm('dispute')}>
                  Open a Dispute
                </button>
              )}
              {can('reclaim') && (
                <button className="btn coral" disabled={!!task || noGas} onClick={() => run('Reclaim', [ACTION_STAGES.send], (ctx) => reclaim(ctx, c))}>
                  Reclaim {t.format(BigInt(job.price))} {t.symbol}
                </button>
              )}
              {can('review') && (
                <button className="btn coral" disabled={!!task || noGas} onClick={() => setForm('review')}>
                  Leave a Review
                </button>
              )}
              {noGas && <span className="why">Needs {config.nativeSymbol} gas on this Customer key</span>}
            </div>
          )}

          {(form === 'revise' || form === 'dispute') && (
            <>
              <label className="field">
                {form === 'revise' ? 'What should change' : 'Why you are disputing the Delivery'}
                <textarea
                  className="input"
                  rows={4}
                  style={{ height: 'auto', resize: 'vertical' }}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  aria-label={form === 'revise' ? 'Revision note' : 'Dispute statement'}
                  autoFocus
                />
              </label>
              <span className="faint" style={{ fontSize: 13 }}>
                {form === 'revise'
                  ? 'Sealed to the Provider and your key. The Provider gets the delivery time again; each Job has one Revision.'
                  : 'Sealed to the Provider and your key. The Committee rules once the Provider responds or the response window passes.'}
              </span>
              <div className="blocked">
                <button
                  className="btn coral"
                  disabled={!!task || noGas || !text.trim()}
                  onClick={() =>
                    run(form === 'revise' ? 'Revision' : 'Dispute', [ACTION_STAGES.seal, ACTION_STAGES.send], (ctx) =>
                      (form === 'revise' ? requestRevision : openDispute)(ctx, c, text, docs?.providerInbox ?? null),
                    )
                  }
                >
                  {form === 'revise' ? 'Send the Revision request' : 'Open the Dispute'}
                </button>
                <button className="btn ghost" disabled={!!task} onClick={() => setForm(null)}>
                  Cancel
                </button>
                {noGas ? <span className="why">Needs {config.nativeSymbol} gas on this Customer key</span> : !text.trim() && <span className="why">Needs {form === 'revise' ? 'what should change' : 'your statement'}</span>}
              </div>
            </>
          )}

          {form === 'review' && (
            <>
              <label className="field">
                Score
                <select className="input" value={score} onChange={(e) => setScore(Number(e.target.value))} aria-label="Score">
                  {[5, 4, 3, 2, 1].map((n) => (
                    <option key={n} value={n}>
                      {n} / 5
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                Note (public, up to {MAX_NOTE_BYTES} bytes)
                <textarea className="input" rows={3} style={{ height: 'auto', resize: 'vertical' }} value={text} onChange={(e) => setText(e.target.value)} aria-label="Review note" />
              </label>
              <span className="faint" style={{ fontSize: 13 }}>
                Your Review is public on {job.status === 'Ruled' ? 'the Ruling' : 'the release'}, with the Job id and no Customer name. {noteBytes}/{MAX_NOTE_BYTES} bytes.
              </span>
              <div className="blocked">
                <button
                  className="btn coral"
                  disabled={!!task || noGas || noteBytes > MAX_NOTE_BYTES}
                  onClick={() => run('Review', [ACTION_STAGES.send], (ctx) => review(ctx, c, score, text))}
                >
                  Publish the Review
                </button>
                <button className="btn ghost" disabled={!!task} onClick={() => setForm(null)}>
                  Cancel
                </button>
                {noGas ? <span className="why">Needs {config.nativeSymbol} gas on this Customer key</span> : noteBytes > MAX_NOTE_BYTES && <span className="why">Note is over {MAX_NOTE_BYTES} bytes</span>}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Doc({ title, body }: { title: string; body: string }) {
  return (
    <div>
      <div className="eyebrow">{title}</div>
      <pre className="mono" style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>
        {body}
      </pre>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="fee-row">
      <span>{label}</span>
      <span>{children}</span>
    </div>
  );
}
