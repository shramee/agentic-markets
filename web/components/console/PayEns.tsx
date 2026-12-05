'use client';

import { useState } from 'react';
import type { Hex } from 'viem';
import { useMist } from '@/lib/client/MistProvider';
import { toUnits } from '@/lib/shared/config';
import { validLabel } from '@/lib/shared/names';
import type { MistReceive, Review } from '@/lib/shared/receive';
import { AddressLink, TxLink } from './Links';
import { useToken } from './format';
import { RelayFee, useRelayQuote } from './RelayFee';

interface Resolved {
  name: string;
  address: Hex | null;
  mistReceive: MistReceive | null;
  reviews: Review[];
  managed: boolean;
}

export function PayEns() {
  const t = useToken();
  const { api, payPrivately, shielded, task, config, unlocked } = useMist();
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState<Resolved | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [amount, setAmount] = useState('1');
  const [paid, setPaid] = useState<Hex | null>(null);

  const lookup = async (name: string) => {
    try {
      setTarget(await api<Resolved>(`/api/ens/resolve/${encodeURIComponent(name)}`));
    } catch (err) {
      setLookupError((err as Error).message);
    }
  };

  const resolve = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setTarget(null);
    setPaid(null);
    setLookupError(null);
    await lookup(query.includes('.') ? query.trim() : `${query.trim()}.${config.ensParent}`);
  };

  let units = 0n;
  try {
    units = toUnits(amount || '0', t.decimals);
  } catch {}

  // A private payment stays a note: a fee withdrawal before it pays the relayer.
  const fee = useRelayQuote(unlocked && !!target?.mistReceive && !paid ? { privateSend: true } : null);
  const maxIn = fee.quote ? BigInt(fee.quote.terms.swapToFeeAmount) : 0n;

  const pay = async () => {
    if (!target?.mistReceive || !fee.quote) return;
    const tx = await payPrivately(target.name, target.mistReceive, units, fee.quote);
    if (tx) setPaid(tx);
  };

  const avg = target?.reviews.length ? target.reviews.reduce((s, r) => s + r.score, 0) / target.reviews.length : null;

  return (
    <section className="panel pay">
      <div className="panel-head">
        <h2>
          <span className="panel-index">04</span>Pay .eth privately
        </h2>
      </div>
      <div className="panel-body">
        <form className="row" onSubmit={resolve}>
          <input className="input" value={query} onChange={(e) => setQuery(e.target.value.toLowerCase())} placeholder={`name.${config.ensParent}`} aria-label="ENS name" />
          <button className="btn ghost" type="submit" disabled={!query.trim()}>
            Resolve
          </button>
        </form>
        {lookupError && <div className="notice error">{lookupError}</div>}

        {target && (
          <div className="ens-card">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h3>{target.name}</h3>
              {target.mistReceive ? (
                <span className="tag coral">
                  <span className="dot" /> mist.receive
                </span>
              ) : (
                <span className="tag">no mist.receive</span>
              )}
            </div>
            <div className="row" style={{ fontSize: 13 }}>
              <span className="faint">addr</span>
              {target.address ? <AddressLink address={target.address} /> : <span className="faint">not set (private receive name)</span>}
            </div>
            <div className="row" style={{ fontSize: 13 }}>
              <span className="faint">reviews</span>
              {avg === null ? (
                <span className="faint">none yet</span>
              ) : (
                <span>
                  <span className="stars">{'■'.repeat(Math.round(avg))}{'□'.repeat(5 - Math.round(avg))}</span> {avg.toFixed(1)} · {target.reviews.length}
                </span>
              )}
            </div>
            {target.reviews.slice(-3).reverse().map((r, i) => (
              <div key={i} className="review">
                <span className="faint">{r.by}</span> · {r.score}/5 {r.note && <>· “{r.note}”</>}
              </div>
            ))}

            {target.mistReceive && !paid && (
              <>
                <div className="row">
                  <div className="input-suffix" style={{ flex: 1 }}>
                    <input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount" />
                    <span>{t.symbol}</span>
                  </div>
                  <button className="btn coral" onClick={pay} disabled={!!task || units <= 0n || units + maxIn > shielded || !fee.quote}>
                    Pay privately
                  </button>
                </div>
                <RelayFee {...fee} />
                <span className="faint" style={{ fontSize: 13 }}>
                  From your shielded {t.format(shielded)} {t.symbol}. The chain sees a spend, not who it paid.
                </span>
              </>
            )}
            {paid && (
              <div className="notice ok">
                Paid {t.format(units)} {t.symbol} to {target.name}. <TxLink hash={paid} />
              </div>
            )}
            {paid && target.managed && target.address && <ReviewForm name={target.name} onDone={() => lookup(target.name)} />}
          </div>
        )}

        <hr className="divider" />
        <ReceiveName />
      </div>
    </section>
  );
}

function ReviewForm({ name, onDone }: { name: string; onDone: () => void }) {
  const { api, runTask, task } = useMist();
  const [score, setScore] = useState(5);
  const [note, setNote] = useState('');
  const [done, setDone] = useState(false);
  if (done) return <div className="faint" style={{ fontSize: 13 }}>Review saved to {name}&apos;s agent.reviews record.</div>;
  return (
    <div className="stack-sm">
      <span className="stat-label">Leave a review (optional)</span>
      <div className="row">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} className={`btn sm ${n <= score ? '' : 'ghost'}`} onClick={() => setScore(n)} aria-label={`${n} of 5`}>
            {n}
          </button>
        ))}
      </div>
      <input className="input" placeholder="Short note" maxLength={280} value={note} onChange={(e) => setNote(e.target.value)} />
      <button
        className="btn sm ghost"
        disabled={!!task}
        onClick={() =>
          runTask(`Reviewing ${name}`, ['Writing agent.reviews'], async () => {
            await api(`/api/agents/${encodeURIComponent(name)}/review`, { method: 'POST', body: JSON.stringify({ score, note }) });
            setDone(true);
            onDone();
          })
        }
      >
        Save review
      </button>
    </div>
  );
}

function ReceiveName() {
  const { receiveName, claimReceiveName, checkInbox, task, config } = useMist();
  const [label, setLabel] = useState('');
  const [found, setFound] = useState<number | null>(null);

  if (receiveName) {
    return (
      <div className="stack-sm">
        <span className="stat-label">Your private receive name</span>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <strong>{receiveName}</strong>
          <button className="btn sm ghost" disabled={!!task} onClick={async () => setFound(await checkInbox())}>
            Check inbox
          </button>
        </div>
        <span className="faint" style={{ fontSize: 13 }}>
          {found === null
            ? 'Payments to this name land in your treasury. It has no address record, so it never points at your wallet.'
            : found
              ? `${found} new payment${found > 1 ? 's' : ''} added to your shielded balance.`
              : 'No new payments.'}
        </span>
      </div>
    );
  }

  return (
    <div className="stack-sm">
      <span className="stat-label">Receive privately too</span>
      <span className="faint" style={{ fontSize: 13 }}>
        Claim a name whose payments land in your treasury. It publishes your MIST owner and inbox key, not your wallet.
      </span>
      <div className="row">
        <div className="input-suffix" style={{ flex: 1 }}>
          <input className="input" value={label} onChange={(e) => setLabel(e.target.value.toLowerCase())} placeholder="yourname" aria-label="Receive name" />
          <span>.{config.ensParent}</span>
        </div>
        <button className="btn ghost" disabled={!!task || !validLabel(label)} onClick={() => claimReceiveName(label)}>
          Claim
        </button>
      </div>
    </div>
  );
}
