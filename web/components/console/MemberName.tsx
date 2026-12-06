'use client';

import { useState } from 'react';
import { useMist } from '@/lib/client/MistProvider';
import { validLabel } from '@/lib/shared/names';

/** The owner's own Member name: claim it, or check its inbox for private payments. */
export function MemberName() {
  const { memberName, member, claimMemberName, checkInbox, task, config } = useMist();
  const [label, setLabel] = useState('');
  const [found, setFound] = useState<number | null>(null);

  return (
    <section className="panel" aria-label="Member name">
      <div className="panel-head">
        <h2>Your Member name</h2>
      </div>
      <div className="panel-body">
        {memberName ? (
          <div className="stack-sm">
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
        ) : (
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
        )}
      </div>
    </section>
  );
}
