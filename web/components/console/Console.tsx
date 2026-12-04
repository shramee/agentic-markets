'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { WagmiProvider, useAccount, useConnect, useDisconnect } from 'wagmi';
import { Brand } from '@/components/Brand';
import { makeWagmiConfig } from '@/lib/client/wagmi';
import { MistProvider, useMist } from '@/lib/client/MistProvider';
import type { PublicConfig } from '@/lib/shared/config';
import { AgentFleet } from './AgentFleet';
import { PayEns } from './PayEns';
import { TaskBar } from './TaskBar';
import { TreasuryPanel } from './TreasuryPanel';
import { short } from './format';

export function Console({ config }: { config: PublicConfig }) {
  const [wagmi] = useState(() => makeWagmiConfig(config));
  const [queryClient] = useState(() => new QueryClient());
  return (
    <WagmiProvider config={wagmi}>
      <QueryClientProvider client={queryClient}>
        <MistProvider config={config}>
          <Shell />
        </MistProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}

function WalletButton() {
  const { address, isConnected, connector } = useAccount();
  const { connect, connectors, isPending } = useConnect();
  const { disconnect } = useDisconnect();
  const { config } = useMist();
  if (isConnected && address) {
    return (
      <div className="row" style={{ gap: 8 }}>
        <span className="tag azure">
          <span className="dot" /> {config.chainName}
        </span>
        <span className="mono" title={address}>
          {short(address)}
        </span>
        <span className="faint" style={{ fontSize: 12 }}>
          {connector?.id === 'mock' ? 'dev wallet' : connector?.name}
        </span>
        <button className="btn ghost sm" onClick={() => disconnect()}>
          Disconnect
        </button>
      </div>
    );
  }
  return (
    <div className="row" style={{ gap: 8 }}>
      {connectors.map((c) => (
        <button key={c.uid} className={`btn sm ${c.id === 'mock' ? 'ghost' : ''}`} disabled={isPending} onClick={() => connect({ connector: c, chainId: config.chainId })}>
          {c.id === 'mock' ? 'Dev wallet (anvil #2)' : c.id === 'injected' ? 'Browser wallet' : c.name}
        </button>
      ))}
    </div>
  );
}

function Shell() {
  const { address, unlocked, unlock, task, error, setError, config } = useMist();
  return (
    <>
      <header className="topbar">
        <div className="wrap">
          <Brand />
          <span className="faint" style={{ fontSize: 13 }}>
            Console
          </span>
          <div style={{ marginLeft: 'auto' }}>
            <WalletButton />
          </div>
        </div>
      </header>
      <main className="wrap console">
        {(task || error) && (
          <div className="console-status">
            <TaskBar />
            {error && !task && (
              <div className="notice error row" style={{ justifyContent: 'space-between' }}>
                <span>{error}</span>
                <button className="iconbtn" onClick={() => setError(null)}>
                  dismiss
                </button>
              </div>
            )}
          </div>
        )}

        {!address ? (
          <Gate
            title="Connect a wallet"
            body={`Connect on ${config.chainName} (chain ${config.chainId}). Your wallet pays into the treasury. It never touches an agent.`}
          />
        ) : !unlocked ? (
          <Gate
            title="Unlock your MIST identity"
            body="Sign one message. Your MIST secret comes from that signature and stays in this browser, so the same wallet always opens the same treasury."
            action={
              <button className="btn" onClick={unlock} disabled={!!task}>
                Sign to unlock
              </button>
            }
          />
        ) : (
          <div className="console-grid">
            <TreasuryPanel />
            <AgentFleet />
            <PayEns />
          </div>
        )}
      </main>
    </>
  );
}

function Gate({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  return (
    <div className="panel gate">
      <span className="eyebrow">Console</span>
      <h1>{title}</h1>
      <p className="muted">{body}</p>
      {action}
    </div>
  );
}
