'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { WagmiProvider, useAccount, useConnect, useConnectors, useDisconnect, useSwitchChain, type State } from 'wagmi';
import { Brand } from '@/components/Brand';
import { CustomerJobs } from '@/components/market/CustomerJobs';
import { HireService } from '@/components/market/HireService';
import { ProviderPanel } from '@/components/market/ProviderPanel';
import { ShieldRefunds } from '@/components/market/ShieldRefunds';
import { DEV_WALLET_ID, makeWagmiConfig } from '@/lib/client/wagmi';
import { MistProvider, useMist } from '@/lib/client/MistProvider';
import type { PublicConfig } from '@/lib/shared/config';
import { AgentFleet } from './AgentFleet';
import { ConsoleNav } from './ConsoleNav';
import { McpAccess } from './McpAccess';
import { Overview } from './Overview';
import { PayEns } from './PayEns';
import { currentSection, type SectionId } from './sections';
import { TaskBar } from './TaskBar';
import { TreasuryPanel } from './TreasuryPanel';
import { short } from './format';

export function Console({ config, initialState }: { config: PublicConfig; initialState?: State }) {
  const [wagmi] = useState(() => makeWagmiConfig(config));
  const [queryClient] = useState(() => new QueryClient());
  return (
    <WagmiProvider config={wagmi} initialState={initialState}>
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
  const { disconnect } = useDisconnect();
  if (!isConnected || !address) return null;
  return (
    <div className="row" style={{ gap: 8 }}>
      <ChainTag />
      <span className="mono" title={address}>
        {short(address)}
      </span>
      <span className="faint" style={{ fontSize: 12 }}>
        {connector?.id === DEV_WALLET_ID ? 'dev wallet' : connector?.name}
      </span>
      <button className="btn ghost sm" onClick={() => disconnect()}>
        Disconnect
      </button>
    </div>
  );
}

/** One button per wallet. The generic injected connector shows only when no EIP-6963 wallet announced itself. */
function ConnectButtons() {
  const { connect, isPending, error } = useConnect();
  const connectors = useConnectors();
  const announced = connectors.some((c) => c.type === 'injected' && c.id !== 'injected' && c.id !== DEV_WALLET_ID);
  const wallets = connectors.filter((c) => !(announced && c.id === 'injected'));
  return (
    <div className="stack-sm">
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {wallets.map((c) => (
          <button key={c.uid} className={`btn ${c.id === DEV_WALLET_ID ? 'ghost' : ''}`} disabled={isPending} onClick={() => connect({ connector: c })}>
            {c.id === 'injected' ? 'Browser wallet' : c.name}
          </button>
        ))}
      </div>
      {error && <span className="wallet-ask" style={{ fontSize: 13 }}>{(error as { shortMessage?: string }).shortMessage ?? error.message}</span>}
    </div>
  );
}

function ChainTag() {
  const { chainId } = useAccount();
  const { config } = useMist();
  const ok = chainId === config.chainId;
  return (
    <span className={`tag ${ok ? 'azure' : 'coral'}`}>
      <span className="dot" /> {ok ? config.chainName : `chain ${chainId}`}
    </span>
  );
}

/** Shown while the wallet is on another network, with a one-click switch (it adds the network if missing). */
function ChainGuard() {
  const { chainId, isConnected } = useAccount();
  const { switchChain, isPending, error } = useSwitchChain();
  const { config } = useMist();
  if (!isConnected || chainId === config.chainId) return null;
  return (
    <div className="chain-guard" role="alert">
      <div>
        <strong>Your wallet is on another network{chainId ? ` (chain ${chainId})` : ''}.</strong>
        <div className="faint" style={{ fontSize: 13 }}>
          {error ? (error as { shortMessage?: string }).shortMessage ?? error.message : `This console runs on ${config.chainName} (chain ${config.chainId}, ${config.rpcUrl}).`}
        </div>
      </div>
      <button className="btn coral" disabled={isPending} onClick={() => switchChain({ chainId: config.chainId })}>
        {isPending ? 'Check your wallet…' : `Switch to ${config.chainName}`}
      </button>
    </div>
  );
}

function Shell() {
  const { address, unlocked, unlock, task, error, setError, config } = useMist();
  const { status } = useAccount();
  const section = currentSection(config, useSearchParams());
  // Only the chosen section's panels render. The shell around them stays mounted, so an unlocked Treasury and a running task carry over.
  const panels: Record<SectionId, React.ReactNode> = {
    overview: <Overview />,
    treasury: <TreasuryPanel />,
    agents: <AgentFleet />,
    hire: <HireService />,
    jobs: (
      <>
        <CustomerJobs />
        <ShieldRefunds />
      </>
    ),
    provide: <ProviderPanel />,
    pay: <PayEns />,
    mcp: <McpAccess />,
  };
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
        <ChainGuard />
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

        {!address && status === 'reconnecting' ? (
          <Gate title="Reconnecting your wallet" body="Checking the wallet you used last time." />
        ) : !address ? (
          <Gate
            title="Connect a wallet"
            body={`Connect on ${config.chainName} (chain ${config.chainId}). Your wallet pays into the treasury. It never touches an agent.`}
            action={<ConnectButtons />}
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
          <div className="console-body">
            <ConsoleNav current={section} />
            <div className="console-section">{panels[section]}</div>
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
