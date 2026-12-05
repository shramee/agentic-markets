'use client';
// The relay fee for one spend, quoted before proving: the relayer's max gas
// cost plus its cut, and any gas bought for the recipient, both swapped from
// the spend's withdrawal on Uniswap.
import { useEffect, useState } from 'react';
import { formatGwei } from 'viem';
import type { QuoteFor } from '@/lib/client/chain';
import { useMist } from '@/lib/client/MistProvider';
import type { RelayQuote } from '@/lib/shared/relay';
import { useToken } from './format';

/** Re-quotes every 4 minutes, inside the 10 minutes the relayer keeps a quote. Null quotes nothing. */
export function useRelayQuote(params: QuoteFor | null) {
  const { quote } = useMist();
  const [state, setState] = useState<{ quote: RelayQuote | null; error: string | null }>({ quote: null, error: null });
  const key = JSON.stringify(params);
  useEffect(() => {
    setState({ quote: null, error: null });
    const p = JSON.parse(key) as QuoteFor | null;
    if (!p) return;
    let live = true;
    const load = () =>
      quote(p)
        .then((q) => live && setState({ quote: q, error: null }))
        .catch((e: Error) => live && setState({ quote: null, error: e.message }));
    const first = setTimeout(load, 300);
    const again = setInterval(load, 4 * 60_000);
    return () => {
      live = false;
      clearTimeout(first);
      clearInterval(again);
    };
  }, [key, quote]);
  return state;
}

const native = (v: string) => Number(v).toLocaleString(undefined, { maximumFractionDigits: 4 });

export function RelayFee({ quote, error, recipientLabel = 'the recipient' }: { quote: RelayQuote | null; error: string | null; recipientLabel?: string }) {
  const t = useToken();
  const { config } = useMist();
  if (error) return <div className="notice error">No relay quote: {error}</div>;
  if (!quote) return <div className="fee faint">Quoting the relay fee…</div>;
  const sym = config.nativeSymbol;
  const privateSend = quote.covers > 1;
  return (
    <div className="fee">
      <div className="fee-row">
        <span>Relayer fee</span>
        <span>
          {native(quote.feeNative)} {sym} <span className="faint">≈ {t.format(quote.feeIn, 4)} {t.symbol}</span>
        </span>
      </div>
      <div className="fee-note faint">
        Max gas: {Number(quote.gasLimit).toLocaleString()} gas at {formatGwei(BigInt(quote.gasPrice))} gwei, plus {quote.cutBps / 100}%
        {privateSend ? ', for the fee withdrawal and the private send' : ''}
      </div>
      {Number(quote.gasNative) > 0 && (
        <div className="fee-row">
          <span>Gas for {recipientLabel}</span>
          <span>
            ~{native(quote.gasNative)} {sym} <span className="faint">≈ {t.format(quote.gasIn, 4)} {t.symbol}</span>
          </span>
        </div>
      )}
      <div className="fee-row total">
        <span>Swapped to {sym}</span>
        <span>
          {t.format(quote.terms.swapToFeeAmount, 4)} {t.symbol}
        </span>
      </div>
      <div className="fee-note faint">
        {privateSend
          ? `A withdrawal through the relay middleware sells this on Uniswap v4 and pays the relayer, then the private send goes out.`
          : `Sold on Uniswap v4 in the same transaction. The relayer takes its fee; the rest goes to ${recipientLabel}.`}
      </div>
    </div>
  );
}
