'use client';

import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useMist } from '@/lib/client/MistProvider';
import { validLabel } from '@/lib/shared/names';

/** The button that opens the Claim a Member name dialog. `?claim=1` opens it on arrival, and closing it drops that parameter. */
export function ClaimMemberName({ className = 'btn coral', autoOpen = false }: { className?: string; autoOpen?: boolean }) {
  const { claimMemberName, task, config } = useMist();
  const [open, setOpen] = useState(autoOpen);
  const [label, setLabel] = useState('');
  const close = () => {
    setOpen(false);
    if (autoOpen) window.history.replaceState(window.history.state, '', '/app?section=offer');
  };
  const valid = validLabel(label);
  return (
    <>
      <button className={className} disabled={!!task || !config.ensParent} onClick={() => setOpen(true)}>
        Claim a Member name
      </button>
      {open && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Claim a Member name">
          <div className="modal">
            <div className="panel-head">
              <h2>Claim a Member name</h2>
              {!task && (
                <button className="iconbtn" onClick={close}>
                  close
                </button>
              )}
            </div>
            <div className="panel-body">
              <span className="faint" style={{ fontSize: 13 }}>
                A name that resolves to a Member key derived from your MIST secret, never your wallet. Private payments to it land in your treasury.
              </span>
              <div className="input-suffix">
                <input className="input" value={label} onChange={(e) => setLabel(e.target.value.toLowerCase())} placeholder="yourname" aria-label="Member name" autoFocus />
                <span>.{config.ensParent}</span>
              </div>
              <button
                className="btn coral block"
                disabled={!!task || !valid}
                onClick={async () => {
                  if (await claimMemberName(label)) close();
                }}
              >
                Claim {valid ? `${label}.${config.ensParent}` : ''}
              </button>
              {!valid && <span className="why">{label ? 'Names are 3–32 characters: a-z, 0-9 and inner hyphens' : 'Needs a name'}</span>}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** The owner's own Member name: claim it, or check its inbox for private payments. */
export function MemberName() {
  const { memberName, member, checkInbox, task } = useMist();
  const params = useSearchParams();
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
          <div className="empty">
            No Member name yet.
            <ClaimMemberName autoOpen={params.get('claim') === '1'} />
          </div>
        )}
      </div>
    </section>
  );
}
