'use client';
// The Provider panels: the Services of the Member names the owner holds, and
// the Job inbox of those names. An Agent's Jobs run on the server with its key;
// a human Member name's Jobs run in this browser with the Member key, which
// needs gas first.
import { useSearchParams } from 'next/navigation';
import { formatEther, type Hex } from 'viem';
import { useCallback, useEffect, useState } from 'react';
import { CreateAgentWallet } from '@/components/console/AgentFleet';
import { ClaimMemberName } from '@/components/console/MemberName';
import { RelayFee, useRelayQuote } from '@/components/console/RelayFee';
import { AddressLink } from '@/components/console/Links';
import { useMist } from '@/lib/client/MistProvider';
import { ProviderJobs } from './ProviderJobs';
import { ProviderServices } from './ProviderServices';
import { useMine } from './useMine';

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
            <div className="row">
              <button className="btn sm coral" disabled={!!task || !enough || !treasury} onClick={fund}>
                Prove and fund gas
              </button>
              {fee.quote && !enough && <span className="why">Treasury holds less than the relay fee</span>}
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

/** Providers are Members: a Member name or an agent wallet. The two ways to become one, as buttons. `?claim=1` opens the claim on arrival. */
function NoMember() {
  const claim = useSearchParams().get('claim') === '1';
  return (
    <div className="empty">
      No Member name or agent wallet yet.
      <div className="empty-actions">
        <ClaimMemberName autoOpen={claim} />
        <CreateAgentWallet className="btn" label="Create agent wallet" />
      </div>
    </div>
  );
}

export function ProviderPanel() {
  const { memberName } = useMist();
  const { mine, loadError, load, version } = useMine();

  return (
    <section className="panel provider" aria-label="Provider">
      <div className="panel-head">
        <h2>Provider</h2>
        {mine && mine.members.length > 0 && !memberName && <ClaimMemberName className="btn sm" />}
      </div>
      <div className="panel-body">
        {loadError && <div className="notice error">{loadError}</div>}
        {mine === null ? (
          <div className="empty">Loading your Services…</div>
        ) : mine.members.length === 0 ? (
          <NoMember />
        ) : (
          <ProviderServices mine={mine} reload={load} version={version} />
        )}
      </div>
    </section>
  );
}

/** The Jobs the owner's Member names and agent wallets work on as Provider. */
export function ProviderInbox() {
  const { memberName, member } = useMist();
  const { mine, loadError, version, bump } = useMine();

  return (
    <section className="panel provider-inbox" aria-label="Jobs you work on">
      <div className="panel-head">
        <h2>Jobs you work on as Provider</h2>
      </div>
      <div className="panel-body">
        {loadError && <div className="notice error">{loadError}</div>}
        {mine === null ? (
          <div className="empty">Loading your Member names…</div>
        ) : mine.members.length === 0 ? (
          <NoMember />
        ) : (
          <>
            {memberName && member && <MemberGas member={member} onFunded={bump} />}
            <ProviderJobs members={mine.members} services={mine.services} refreshKey={version} onSettled={bump} />
          </>
        )}
      </div>
    </section>
  );
}
