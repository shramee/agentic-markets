'use client';
// One payment an agent wallet made or received, as `GET /api/agents` lists it.
import { TxLink } from './Links';
import { useToken } from './format';

export interface TxLog {
  id: number;
  type: 'fund' | 'x402' | 'private_pay' | 'transfer' | 'withdraw' | 'hire';
  to_target: string;
  amount: number;
  tx_hash: string;
  created_at: string;
}

const TYPE_LABEL: Record<TxLog['type'], string> = { fund: 'Funded', x402: 'x402', private_pay: 'Private pay', transfer: 'Transfer', withdraw: 'Withdrawn', hire: 'Hired' };

/** A table row for `log`, with the agent wallet's name in front when `wallet` is given. */
export function LogRow({ log, wallet }: { log: TxLog; wallet?: string }) {
  const t = useToken();
  return (
    <tr>
      {wallet !== undefined && <td>{wallet}</td>}
      <td>
        <span className={`tag ${log.type === 'fund' ? 'ok' : log.type === 'private_pay' ? 'coral' : ''}`}>{TYPE_LABEL[log.type]}</span>
      </td>
      <td className="truncate" style={{ maxWidth: 160 }} title={log.to_target}>
        {log.to_target.startsWith('0x') ? `${log.to_target.slice(0, 8)}…` : log.to_target}
      </td>
      <td>{t.format(log.amount)}</td>
      {wallet !== undefined && <td className="faint">{new Date(log.created_at).toLocaleString()}</td>}
      <td>
        <TxLink hash={log.tx_hash} />
      </td>
    </tr>
  );
}
