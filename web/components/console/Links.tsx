'use client';

import { useState } from 'react';
import { addressUrl, txUrl } from '@/lib/shared/config';
import { useMist } from '@/lib/client/MistProvider';
import { short } from './format';

export function TxLink({ hash }: { hash: string }) {
  const { config } = useMist();
  const url = txUrl(config, hash);
  return url ? (
    <a className="link mono" href={url} target="_blank" rel="noreferrer">
      {short(hash, 6)}
    </a>
  ) : (
    <span className="mono" title={hash}>
      {short(hash, 6)}
    </span>
  );
}

export function AddressLink({ address }: { address: string }) {
  const { config } = useMist();
  const [copied, setCopied] = useState(false);
  const url = addressUrl(config, address);
  return (
    <span className="row" style={{ gap: 4 }}>
      {url ? (
        <a className="link mono" href={url} target="_blank" rel="noreferrer" title={address}>
          {short(address)}
        </a>
      ) : (
        <span className="mono" title={address}>
          {short(address)}
        </span>
      )}
      <button
        className="iconbtn"
        onClick={() => navigator.clipboard.writeText(address).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1200)))}
        aria-label="Copy address"
      >
        {copied ? '✓' : 'copy'}
      </button>
    </span>
  );
}
