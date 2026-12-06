'use client';

import { useState } from 'react';
import { isAddress, type Hex } from 'viem';
import { fromUnits, toUnits } from '@/lib/shared/config';
import { useMist } from '@/lib/client/MistProvider';
import { AddressLink, TxLink } from './Links';
import { native, useToken } from './format';
import { RelayFee, useRelayQuote } from './RelayFee';

export function TreasuryPanel() {
  const t = useToken();
  const { shielded, publicUsdc, native: gas, config, address, isMember, backend, faucet, addToTreasury, task, refresh } = useMist();
  const [amount, setAmount] = useState('50');
  let units = 0n;
  try {
    units = toUnits(amount || '0', t.decimals);
  } catch {}
  const busy = !!task;

  return (
    <section className="panel treasury">
      <div className="panel-head">
        <h2>Treasury</h2>
        <span className={`tag ${isMember ? 'ok' : ''}`}>
          <span className="dot" /> {isMember ? 'Reserve member' : 'Not joined yet'}
        </span>
      </div>
      <div className="panel-body treasury-body">
        <div className="treasury-col">
          <div className="stat">
            <span className="stat-label">Shielded balance</span>
            <span className="stat-value" data-testid="overview-shielded">
              {t.format(shielded)}
              <small>{t.symbol}</small>
            </span>
            <span className="faint" style={{ fontSize: 13 }}>
              Private notes in MIST. Only this browser can open them.
            </span>
          </div>

          <div className="row faint" style={{ justifyContent: 'space-between', fontSize: 12 }}>
            <span>Wallet {address && <AddressLink address={address} />}</span>
            <button className="iconbtn" onClick={() => void refresh()} title="Read the wallet's balances from chain now">
              refresh
            </button>
          </div>
          <div className="stats" style={{ marginTop: -8 }}>
            <div className="stat">
              <span className="stat-label">{t.symbol}</span>
              <span>{t.format(publicUsdc)}</span>
            </div>
            <div className="stat">
              <span className="stat-label">Gas</span>
              <span>
                {native(gas)} {config.nativeSymbol}
              </span>
            </div>
          </div>

          <button className="btn ghost" onClick={faucet} disabled={busy}>
            Get 100 test {t.symbol}
          </button>
        </div>

        <div className="treasury-col">
          <label className="field">
            Add to treasury
            <div className="input-suffix">
              <input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount to shield" />
              <span>{t.symbol}</span>
            </div>
          </label>
          <button
            className="btn"
            disabled={busy || units <= 0n || units > publicUsdc}
            onClick={async () => {
              if (await addToTreasury(units)) setAmount('');
            }}
          >
            Shield into MIST
          </button>
          {units <= 0n ? <span className="why">Needs an amount</span> : units > publicUsdc && <span className="why">Wallet holds {t.format(publicUsdc)} {t.symbol}</span>}
        </div>

        <Withdraw />

        <div className="faint treasury-prover" style={{ fontSize: 12 }}>
          Prover: Web Worker on {backend ?? 'loading…'}
        </div>
      </div>
    </section>
  );
}

/** A ZK withdrawal from the shielded balance to any address, sent by the relayer and paid out of the withdrawal. */
function Withdraw() {
  const t = useToken();
  const { shielded, address, withdraw, task, unlocked } = useMist();
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [done, setDone] = useState<{ hash: Hex; to: string; amount: bigint } | null>(null);
  const units = t.parse(amount) ?? 0n;
  const fee = useRelayQuote(unlocked && units > 0n && isAddress(to) ? { recipient: to as Hex } : null);
  const maxIn = fee.quote ? BigInt(fee.quote.terms.swapToFeeAmount) : 0n;
  const problem =
    to && !isAddress(to)
      ? 'Needs a 0x address'
      : units + maxIn > shielded
        ? `Needs ${t.format(units + maxIn)} ${t.symbol} shielded with the relay fee`
        : null;

  return (
    <div className="treasury-col">
      <span className="field">Withdraw privately</span>
      <div className="input-suffix">
        <input className="input mono" placeholder="0x… recipient" value={to} onChange={(e) => setTo(e.target.value.trim())} aria-label="Withdraw to" />
        <span>
          <button className="iconbtn" onClick={() => address && setTo(address)} disabled={!address}>
            my wallet
          </button>
        </span>
      </div>
      <div className="input-suffix">
        <input className="input" inputMode="decimal" placeholder="Amount" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount to withdraw" />
        <span>
          <button className="iconbtn" onClick={() => setAmount(fromUnits(shielded, t.decimals))} disabled={shielded === 0n}>
            max
          </button>
        </span>
      </div>
      {isAddress(to) && units > 0n && <RelayFee {...fee} recipientLabel="the recipient" />}
      <button
        className="btn ghost"
        disabled={!!task || !isAddress(to) || units <= 0n || !!problem || !fee.quote}
        onClick={async () => {
          if (!fee.quote) return;
          const hash = await withdraw(to as Hex, units, fee.quote);
          if (hash) {
            setDone({ hash, to, amount: units });
            setAmount('');
          }
        }}
      >
        Withdraw {units > 0n ? `${t.format(units)} ${t.symbol}` : ''}
      </button>
      {(problem || !to || units <= 0n) && <span className="why">{problem ?? (!to ? 'Needs a recipient' : 'Needs an amount')}</span>}
      {done && (
        <div className="notice ok">
          Sent {t.format(done.amount)} {t.symbol} to <AddressLink address={done.to} />. <TxLink hash={done.hash} />
        </div>
      )}
      <span className="faint" style={{ fontSize: 12 }}>
        One proof in this browser; a relayer submits it, so the chain does not show your wallet. The relay fee comes out of
        the same withdrawal.
      </span>
    </div>
  );
}
