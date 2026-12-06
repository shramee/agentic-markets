'use client';
// The Provider panel: the Services and Job inbox of the Member names the owner
// holds. An Agent's Jobs run on the server with its key; a human Member name's
// Jobs run in this browser with the Member key, which needs gas first.
import { formatEther, type Hex } from 'viem';
import { useCallback, useEffect, useState } from 'react';
import { RelayFee, useRelayQuote } from '@/components/console/RelayFee';
import { AddressLink } from '@/components/console/Links';
import { useMist } from '@/lib/client/MistProvider';
import { ProviderJobs } from './ProviderJobs';
import { ProviderServices, type MineResponse } from './ProviderServices';

const GAS = '1';

/** A human Provider's Member key and its gas: funded by one relayed Treasury withdrawal that buys it on Uniswap. */
function MemberGas({ member, onFunded }: { member: Hex; onFunded: () => void }) {
  const { publicClient, config, shielded, withdraw, task, treasury } = useMist();
  const [balance, setBalance] = useState<bigint | null>(null);
  const [open, setOpen] = useState(false);
  const read = useCallback(() => publicClient.getBalance({ address: member }).then(setBalance, () => setBalance(null)), [publicClient, member]);
  useEffect(() => {
    void read();
  }, [read, task]);
  const fee = useRelayQuote(open ? { recipient: member, gas: GAS } : null);
  const enough = !!fee.quote && BigInt(fee.quote.terms.swapToFeeAmount) <= shielded;
  const fund = async () => {
    if (!fee.quote) return;
    if (await withdraw(member, 0n, fee.quote)) {
      setOpen(false);
      await read();
      onFunded();
    }
  };
  return (
    <div className="fee" aria-label="Member key gas">
      <div className="stack-sm" style={{ padding: 12 }}>
        <div className="fee-row">
          <span>Member key</span>
          <AddressLink address={member} />
        </div>
        <div className="fee-row">
          <span>Gas</span>
          <span data-testid="member-gas">
            {balance === null ? '…' : Number(formatEther(balance)).toLocaleString(undefined, { maximumFractionDigits: 4 })} {config.nativeSymbol}
          </span>
        </div>
        <span className="faint" style={{ fontSize: 13 }}>
          Your Member key accepts, delivers and answers Disputes from this browser, so it pays its own gas. A relayed Treasury withdrawal buys it {GAS} {config.nativeSymbol} on Uniswap.
        </span>
        {open ? (
          <>
            <RelayFee {...fee} recipientLabel="the Member key" />
            {fee.quote && !enough && <div className="notice">Your Treasury holds less than the relay fee.</div>}
            <div className="row">
              <button className="btn sm coral" disabled={!!task || !enough || !treasury} onClick={fund}>
                Prove and fund gas
              </button>
              <button className="btn sm ghost" disabled={!!task} onClick={() => setOpen(false)}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <div className="row">
            <button className="btn sm" disabled={!!task} onClick={() => setOpen(true)}>
              Fund gas
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function ProviderPanel() {
  const { api, consoleKey, memberName, member } = useMist();
  const [mine, setMine] = useState<MineResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => {
    try {
      setMine(await api<MineResponse>('/api/market/services/mine'));
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
    setVersion((v) => v + 1);
  }, [api]);

  // A Member name claimed from the console adds a name to list under.
  useEffect(() => {
    if (consoleKey) void load();
  }, [consoleKey, memberName, load]);

  return (
    <section className="panel provider" aria-label="Provider">
      <div className="panel-head">
        <h2>
          <span className="panel-index">08</span>Provider
        </h2>
      </div>
      <div className="panel-body">
        {loadError && <div className="notice error">{loadError}</div>}
        {mine === null ? (
          <div className="empty">Loading your Services…</div>
        ) : mine.members.length === 0 ? (
          <div className="empty">Providers are Members: claim a Member name or spawn an agent, then list Services under it.</div>
        ) : (
          <>
            <ProviderServices mine={mine} reload={load} version={version} />
            {memberName && member && <MemberGas member={member} onFunded={() => setVersion((v) => v + 1)} />}
            <ProviderJobs members={mine.members} services={mine.services} refreshKey={version} onSettled={() => setVersion((v) => v + 1)} />
          </>
        )}
      </div>
    </section>
  );
}
