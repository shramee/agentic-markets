'use client';
// The Activity section: one feed of the Jobs the owner hired, the Jobs their
// Member names and agent wallets work on as Provider, and what their agent
// wallets paid.
import Link from 'next/link';
import { CustomerJobs } from '@/components/market/CustomerJobs';
import { ProviderInbox } from '@/components/market/ProviderPanel';
import { ShieldRefunds } from '@/components/market/ShieldRefunds';
import { useMist } from '@/lib/client/MistProvider';
import { recentPayments } from '@/lib/client/overview';
import { CreateAgentWallet } from './AgentFleet';
import { LogRow } from './AgentLog';
import { sectionHref } from './sections';
import { useAgents } from './useAgents';

export function Activity() {
  const { config } = useMist();
  return (
    <>
      {config.market && (
        <>
          <CustomerJobs />
          <ShieldRefunds />
          <ProviderInbox />
        </>
      )}
      <WalletPayments />
    </>
  );
}

function WalletPayments() {
  const { agents, loadError, load } = useAgents();

  const payments = agents ? recentPayments(agents) : [];
  return (
    <section className="panel" aria-label="Agent wallet payments">
      <div className="panel-head">
        <h2>Agent wallet payments</h2>
        <button className="iconbtn" onClick={() => void load()}>
          refresh
        </button>
      </div>
      <div className="panel-body">
        {loadError && <div className="notice error">{loadError}</div>}
        {agents === null ? (
          <div className="empty">Loading payments…</div>
        ) : payments.length === 0 ? (
          <div className="empty">
            No agent wallet payments yet.
            {agents.length === 0 ? (
              <CreateAgentWallet className="btn coral" label="Create agent wallet" onClose={() => void load()} />
            ) : (
              <Link className="btn coral" href={sectionHref('wallets')}>
                Open Agent wallets
              </Link>
            )}
          </div>
        ) : (
          <table className="log" data-testid="wallet-payments">
            <tbody>
              {payments.map((p) => (
                <LogRow key={`${p.wallet}-${p.log.id}`} log={p.log} wallet={p.wallet} />
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
