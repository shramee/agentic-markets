'use client';

import { useState } from 'react';
import { toUnits } from '@/lib/shared/config';
import { useMist } from '@/lib/client/MistProvider';
import { AddressLink } from './Links';
import { native, useToken } from './format';

export function TreasuryPanel() {
  const t = useToken();
  const { shielded, publicUsdc, native: gas, config, address, isMember, backend, faucet, addToTreasury, task } = useMist();
  const [amount, setAmount] = useState('50');
  let units = 0n;
  try {
    units = toUnits(amount || '0', t.decimals);
  } catch {}
  const busy = !!task;

  return (
    <section className="panel treasury">
      <div className="panel-head">
        <h2>
          <span className="panel-index">01</span>Treasury
        </h2>
        <span className={`tag ${isMember ? 'ok' : ''}`}>
          <span className="dot" /> {isMember ? 'Reserve member' : 'Not joined yet'}
        </span>
      </div>
      <div className="panel-body">
        <div className="stat">
          <span className="stat-label">Shielded balance</span>
          <span className="stat-value">
            {t.format(shielded)}
            <small>{t.symbol}</small>
          </span>
          <span className="faint" style={{ fontSize: 13 }}>
            Private notes in MIST. Only this browser can open them.
          </span>
        </div>

        <div className="row faint" style={{ justifyContent: 'space-between', fontSize: 12 }}>
          <span>Wallet {address && <AddressLink address={address} />}</span>
          <span>live from chain</span>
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

        <hr className="divider" />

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
        {units > publicUsdc && <span className="faint" style={{ fontSize: 13 }}>That is more than your wallet holds. Use the faucet first.</span>}

        <div className="faint" style={{ fontSize: 12 }}>
          Prover: Web Worker on {backend ?? 'loading…'}
        </div>
      </div>
    </section>
  );
}
