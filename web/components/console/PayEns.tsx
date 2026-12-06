'use client';

import { useState } from 'react';
import type { Hex } from 'viem';
import { useMist } from '@/lib/client/MistProvider';
import { toUnits } from '@/lib/shared/config';
import { validLabel } from '@/lib/shared/names';
import type { MistReceive } from '@/lib/shared/receive';
import { AddressLink, TxLink } from './Links';
import { useToken } from './format';
import { RelayFee, useRelayQuote } from './RelayFee';

interface Resolved {
  name: string;
  address: Hex | null;
  mistReceive: MistReceive | null;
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
              {target.address ? <AddressLink address={target.address} /> : <span className="faint">not set</span>}
            </div>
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
          </div>
        )}

        <hr className="divider" />
        <MemberName />
      </div>
    </section>
  );
}

function MemberName() {
  const { memberName, member, claimMemberName, checkInbox, task, config } = useMist();
  const [label, setLabel] = useState('');
  const [found, setFound] = useState<number | null>(null);

  if (memberName) {
    return (
      <div className="stack-sm">
        <span className="stat-label">Your Member name</span>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <strong data-testid="member-name">{memberName}</strong>
          <button className="btn sm ghost" disabled={!!task} onClick={async () => setFound(await checkInbox())}>
            Check inbox
          </button>
        </div>
        {member && (
          <span className="faint" style={{ fontSize: 13 }}>
            Resolves to your Member key <span className="mono" data-testid="member-address">{member}</span>, not your wallet.
          </span>
        )}
        <span className="faint" style={{ fontSize: 13 }}>
          {found === null
            ? 'Private payments to this name land in your treasury.'
            : found
              ? `${found} new payment${found > 1 ? 's' : ''} added to your shielded balance.`
              : 'No new payments.'}
        </span>
      </div>
    );
  }

  return (
    <div className="stack-sm">
      <span className="stat-label">Claim your Member name</span>
      <span className="faint" style={{ fontSize: 13 }}>
        A name that resolves to a Member key derived from your MIST secret, never your wallet. Private payments to it land in your treasury.
      </span>
      <div className="row">
        <div className="input-suffix" style={{ flex: 1 }}>
          <input className="input" value={label} onChange={(e) => setLabel(e.target.value.toLowerCase())} placeholder="yourname" aria-label="Member name" />
          <span>.{config.ensParent}</span>
        </div>
        <button className="btn ghost" disabled={!!task || !validLabel(label)} onClick={() => claimMemberName(label)}>
          Claim
        </button>
      </div>
    </div>
  );
}
