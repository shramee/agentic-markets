import { createConfig, http, type CreateConnectorFn } from 'wagmi';
import { injected, mock } from 'wagmi/connectors';
import { chainOf, type PublicConfig } from '@/lib/shared/config';

/** anvil dev account #2: unlocked on the dev chain, so the RPC signs for it. */
export const DEV_ACCOUNT = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' as const;

export function makeWagmiConfig(cfg: PublicConfig) {
  const chain = chainOf(cfg);
  const connectors: CreateConnectorFn[] = [injected({ shimDisconnect: true })];
  if (cfg.devWallet) connectors.push(mock({ accounts: [DEV_ACCOUNT], features: { reconnect: true } }));
  return createConfig({
    chains: [chain],
    connectors,
    transports: { [chain.id]: http(cfg.rpcUrl) },
    ssr: true,
  });
}
