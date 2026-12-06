'use client';
// The Committee page: Jobs in Dispute with the documents parties revealed,
// each checked here against the Job's on-chain hash, and a Ruling prepared for
// the Committee's member keys to sign. No key reaches the browser: the page
// shows the exact command that signs and submits the Ruling.
import { useCallback, useEffect, useState } from 'react';
import { CodeBlock } from '@/components/CodeBlock';
import { addressUrl, fromUnits, type PublicConfig } from '@/lib/shared/config';
import {
  MAX_BPS,
  canRule,
  prepareRuling,
  rulingSplit,
  verifyReveal,
  type DisputeCase,
  type RevealCheck,
} from '@/lib/shared/market-committee';

interface Caseload {
  escrow: string;
  committee: { account: string; address: string } | null;
  /** The chain's latest block time, unix seconds. */
  now: number;
  cases: DisputeCase[];
}

const when = (sec: number | null) => (sec === null ? 'n/a' : new Date(sec * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC');
const short = (a: string, n = 6) => (a.length > 2 * n + 4 ? `${a.slice(0, n + 2)}…${a.slice(-n)}` : a);

const CHECK_LABEL: Record<RevealCheck, { text: string; tag: string }> = {
  unrevealed: { text: 'not revealed', tag: '' },
  verified: { text: 'matches on-chain hash', tag: 'ok' },
  mismatch: { text: 'does not match', tag: 'coral' },
};

export function Committee({ config }: { config: PublicConfig }) {
  const [data, setData] = useState<Caseload | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Chain time, kept ticking between loads so deadlines update while the page is open.
  const [skew, setSkew] = useState(0);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/market/committee', { cache: 'no-store' });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? res.statusText);
      setSkew(body.now - Math.floor(Date.now() / 1000));
      setData(body);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 10_000);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    const tick = () => setNow(Math.floor(Date.now() / 1000) + skew);
    tick();
    const timer = setInterval(tick, 1_000);
    return () => clearInterval(timer);
  }, [skew]);

  const open = data?.cases.filter((c) => c.job.status === 'Disputed') ?? [];
  const ruled = data?.cases.filter((c) => c.job.status === 'Ruled') ?? [];
  const committee = data?.committee ?? config.market?.committee ?? null;

  return (
    <div className="stack-sm" style={{ gap: 24 }}>
      <section className="panel">
        <div className="panel-head">
          <h2>
            <span className="panel-index">01</span>Committee
          </h2>
        </div>
        <div className="panel-body">
          <p className="muted" style={{ margin: 0 }}>
            The Committee is a Hedera account whose key is a threshold key list. It rules on a Dispute with no time limit once the Provider has responded
            or the response window has passed, splitting the price in basis points with a public reason.
          </p>
          {committee && (
            <div className="fee">
              <Row label="Account">
                {config.explorerUrl ? (
                  <a className="link mono" href={`${config.explorerUrl}/account/${committee.account}`} target="_blank" rel="noreferrer">
                    {committee.account}
                  </a>
                ) : (
                  <span className="mono">{committee.account}</span>
                )}
              </Row>
              <Row label="Address the Escrow checks">
                <Link config={config} address={committee.address} />
              </Row>
              <Row label="Escrow">{data ? <Link config={config} address={data.escrow} /> : <span className="faint">…</span>}</Row>
            </div>
          )}
          <div className="fee-note faint">
            A party reveals a document by sending its opening to the app. The page checks each opening against the hash the Escrow records on the Job
            and the Job&apos;s Customer and Provider. That check shows the document is the one committed to. It cannot show that the copy sealed to the
            other party opens for them.
          </div>
        </div>
      </section>

      {error && <div className="notice error">{error}</div>}

      <section className="panel">
        <div className="panel-head">
          <h2>
            <span className="panel-index">02</span>Open Disputes
          </h2>
          <span className="tag">{open.length}</span>
        </div>
        <div className="panel-body">
          {!data ? (
            <div className="empty">Loading Disputes…</div>
          ) : open.length === 0 ? (
            <div className="empty">No Job is in Dispute.</div>
          ) : (
            open.map((c) => <Dispute key={c.job.id} c={c} config={config} escrow={data.escrow} committee={committee} now={now} />)
          )}
        </div>
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>
            <span className="panel-index">03</span>Rulings
          </h2>
          <span className="tag">{ruled.length}</span>
        </div>
        <div className="panel-body">
          {!data ? (
            <div className="empty">Loading Rulings…</div>
          ) : ruled.length === 0 ? (
            <div className="empty">The Committee has not ruled yet.</div>
          ) : (
            ruled.map((c) => <Dispute key={c.job.id} c={c} config={config} escrow={data.escrow} committee={committee} now={now} />)
          )}
        </div>
      </section>
    </div>
  );
}

function Dispute({ c, config, escrow, committee, now }: { c: DisputeCase; config: PublicConfig; escrow: string; committee: Caseload['committee']; now: number }) {
  const { job } = c;
  const decimals = config.token.decimals;
  const money = (v: bigint | string) => `${fromUnits(v, decimals)} ${config.token.symbol}`;
  const can = canRule(job, now);
  const ruledStatus = job.status === 'Ruled';

  return (
    <article className="committee-case" aria-label={`Job ${job.id}`} style={{ display: 'grid', gap: 12, paddingBottom: 20, borderBottom: '1px solid var(--line)' }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <strong>Job #{job.id}</strong>
        <span className={`tag ${ruledStatus ? 'ok' : 'coral'}`}>{job.status}</span>
      </div>
      <div className="fee">
        <Row label="Provider">
          {job.providerName ?? short(job.providerNamehash)} <span className="faint">(</span>
          <Link config={config} address={job.provider} />
          <span className="faint">)</span>
        </Row>
        <Row label="Customer key">
          <Link config={config} address={job.customer} />
        </Row>
        <Row label="Price">{money(job.price)}</Row>
        <Row label="Disputed">{when(job.disputedAt)}</Row>
        <Row label="Provider can respond until">{when(job.respondBy)}</Row>
        <Row label="Provider response">{job.responseHash ? <span className="tag ok">responded</span> : <span className="faint">none yet</span>}</Row>
        {job.disputeHash && (
          <Row label="Dispute statement hash">
            <span className="mono" title={job.disputeHash}>
              {short(job.disputeHash)}
            </span>
          </Row>
        )}
      </div>

      <div>
        <div className="eyebrow" style={{ marginBottom: 6 }}>
          Documents
        </div>
        <table className="log">
          <tbody>
            {c.documents.map((d) => {
              const check = verifyReveal(job, d, d.opening);
              const label = CHECK_LABEL[check];
              return (
                <tr key={d.hash} aria-label={`${d.kind} ${check}`}>
                  <td style={{ textTransform: 'capitalize' }}>{d.kind}</td>
                  <td>
                    <span className="mono" title={d.hash}>
                      {short(d.hash)}
                    </span>
                  </td>
                  <td>
                    <span className={`tag ${label.tag}`}>{label.text}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {c.documents.map((d) => {
          if (verifyReveal(job, d, d.opening) !== 'verified' || !d.opening) return null;
          return (
            <details key={d.hash} open style={{ marginTop: 8 }}>
              <summary>
                <span style={{ textTransform: 'capitalize' }}>{d.kind}</span> as revealed
              </summary>
              <pre style={{ whiteSpace: 'pre-wrap', margin: '8px 0 0' }}>{d.opening.body}</pre>
            </details>
          );
        })}
      </div>

      {ruledStatus ? (
        <Outcome job={job} money={money} />
      ) : (
        <RulingForm job={job} config={config} escrow={escrow} committee={committee} money={money} can={can} />
      )}
    </article>
  );
}

function Outcome({ job, money }: { job: DisputeCase['job']; money: (v: bigint | string) => string }) {
  return (
    <div className="fee" aria-label="Ruling">
      <Row label="Customer's share">
        {job.customerBps !== null ? `${job.customerBps / 100}% (${job.customerBps} bps)` : 'n/a'}
        {job.refunded && ` · ${money(job.refunded)} paid to the Customer key`}
      </Row>
      <Row label="Provider received">{job.paidToProvider ? money(job.paidToProvider) : 'nothing'}</Row>
      <Row label="Platform Fee">{job.platformFee ? money(job.platformFee) : 'none'}</Row>
      <Row label="Reason">{job.rulingReason ?? 'n/a'}</Row>
      <Row label="Ruled at">{when(job.closedAt)}</Row>
    </div>
  );
}

function RulingForm({
  job,
  config,
  escrow,
  committee,
  money,
  can,
}: {
  job: DisputeCase['job'];
  config: PublicConfig;
  escrow: string;
  committee: Caseload['committee'];
  money: (v: bigint | string) => string;
  can: ReturnType<typeof canRule>;
}) {
  const [bps, setBps] = useState('5000');
  const [reason, setReason] = useState('');
  const n = bps.trim() === '' ? Number.NaN : Number(bps);
  const prepared = committee
    ? prepareRuling({ job, customerBps: n, reason, escrow: escrow as `0x${string}`, committeeAccount: committee.account })
    : { error: 'The Committee account is not configured on this server.' };
  const split = Number.isInteger(n) && n >= 0 && n <= MAX_BPS ? rulingSplit(job.price, n) : null;

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div className="eyebrow">Prepare a Ruling</div>
      {!can.ok && <div className="notice">{can.reason}</div>}
      <label className="field">
        Customer&apos;s share (basis points, 10000 is the whole price)
        <input className="input" inputMode="numeric" value={bps} onChange={(e) => setBps(e.target.value)} aria-label={`Customer share of Job ${job.id} in basis points`} />
      </label>
      <label className="field">
        Public reason
        <textarea
          className="input"
          rows={3}
          style={{ height: 'auto', resize: 'vertical' }}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          aria-label={`Reason for the Ruling on Job ${job.id}`}
        />
      </label>
      {split && (
        <div className="fee" aria-label="Payouts">
          <Row label="Customer key receives">{money(split.toCustomer)}</Row>
          <Row label="Provider's share">{money(split.providerShare)}</Row>
          <Row label="Platform Fee (25% of the Provider's share)">{money(split.fee)}</Row>
          <Row label="Provider receives">{money(split.toProvider)}</Row>
        </div>
      )}
      {'error' in prepared ? (
        reason.trim() || !Number.isInteger(n) ? <div className="notice error">{prepared.error}</div> : null
      ) : !can.ok ? null : (
        <>
          <CodeBlock label={`Sign with the Committee's member keys (${committee?.account})`} code={prepared.ruling.command} />
          <div className="fee-note faint">
            Run it from the repository root, where .dev/committee-keys.json holds the member keys. It signs with every member key in the file; add a
            number after the call data to sign with only that many, which must reach the account&apos;s threshold. It sends{' '}
            <code>rule({prepared.ruling.jobId}, {prepared.ruling.customerBps}, …)</code> from the Committee account.
          </div>
        </>
      )}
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

function Link({ config, address }: { config: PublicConfig; address: string }) {
  const url = addressUrl(config, address);
  return url ? (
    <a className="link mono" href={url} target="_blank" rel="noreferrer" title={address}>
      {short(address, 4)}
    </a>
  ) : (
    <span className="mono" title={address}>
      {short(address, 4)}
    </span>
  );
}
