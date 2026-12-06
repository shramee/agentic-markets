'use client';
// Refunds and split Rulings pay a Job's one-time Customer key. This panel finds
// the TestUSDC left on spent keys and shields it back into the Treasury, each
// key depositing into MIST and paying its own gas.
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AddressLink, TxLink } from '@/components/console/Links';
import { native, useToken } from '@/components/console/format';
import { useMist } from '@/lib/client/MistProvider';
import { shieldKeys, shieldStage, spentKeysHolding, type HeldKey, type Shielded } from '@/lib/client/shield';

export function ShieldRefunds() {
  const t = useToken();
  const { config, publicClient, treasury, customerKey, keyStore, runTask, task } = useMist();
  const [held, setHeld] = useState<HeldKey[] | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [results, setResults] = useState<Shielded[]>([]);

  const scan = useCallback(async () => {
    try {
      setHeld(await spentKeysHolding(customerKey, publicClient, config.book.token, keyStore));
      setScanError(null);
    } catch (e) {
      setScanError((e as Error).message);
    }
  }, [customerKey, keyStore, publicClient, config.book.token]);

  // Scan on mount and after every task, so a refund shows once the Escrow pays it.
  const running = useRef(false);
  useEffect(() => {
    if (task || running.current) return;
    running.current = true;
    void scan().finally(() => (running.current = false));
  }, [task, scan]);

  // `?focus=refunds` brings this panel into view on arrival.
  const panel = useRef<HTMLElement>(null);
  const focused = useSearchParams().get('focus') === 'refunds';
  useEffect(() => {
    if (focused && held) panel.current?.scrollIntoView({ block: 'start' });
  }, [focused, held === null]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = (held ?? []).reduce((sum, k) => sum + k.usdc, 0n);

  const go = async () => {
    if (!treasury || !held?.length) return;
    const keys = held;
    const done = await runTask('Shielding refunds', keys.map((k) => shieldStage(k.index)), (step) => shieldKeys({ config, pub: publicClient, treasury, keys, step }));
    if (done) setResults(done);
  };

  return (
    <section className="panel shield" ref={panel}>
      <div className="panel-head">
        <h2>Refunds to shield</h2>
        <button className="iconbtn" disabled={!!task} onClick={() => void scan()}>
          rescan
        </button>
      </div>
      <div className="panel-body">
        {scanError && <div className="notice error">{scanError}</div>}
        {held === null ? (
          <div className="empty">Reading your Customer keys…</div>
        ) : held.length === 0 ? (
          <div className="empty">
            <div className="blocked">
              <button className="btn coral" disabled>
                Shield into the Treasury
              </button>
              <span className="why">No {t.symbol} on your Customer keys</span>
            </div>
          </div>
        ) : (
          <>
            <p className="muted" style={{ margin: 0 }}>
              Refunds and Rulings pay the one-time key that funded the Job. Each key below deposits its {t.symbol} into your Treasury and pays its own gas.
            </p>
            <table className="log">
              <tbody>
                {held.map((k) => (
                  <tr key={k.index}>
                    <td className="faint">#{k.index}</td>
                    <td>
                      <AddressLink address={k.account.address} />
                    </td>
                    <td>
                      {t.format(k.usdc, 4)} {t.symbol}
                    </td>
                    <td className="faint">
                      {native(k.native)} {config.nativeSymbol} gas
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <button className="btn coral block" disabled={!!task || !treasury} onClick={go}>
              Shield {t.format(total, 4)} {t.symbol} into the Treasury
            </button>
          </>
        )}
        {results.length > 0 && (
          <div className="fee" aria-label="Shielded refunds">
            {results.map((r) => (
              <div className="fee-row" key={r.index}>
                <span>Customer key #{r.index}</span>
                <span>
                  {r.depositTx && !r.error ? (
                    <>
                      {t.format(r.amount, 4)} {t.symbol} <TxLink hash={r.depositTx} />
                    </>
                  ) : (
                    <span className="faint">{r.error}</span>
                  )}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
