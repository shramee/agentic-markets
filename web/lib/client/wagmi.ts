import { createConfig, http, type CreateConnectorFn } from 'wagmi';
import { injected } from 'wagmi/connectors';
import { chainOf, type PublicConfig } from '@/lib/shared/config';
import { devWalletProvider } from './devWallet';

export const DEV_WALLET_ID = 'devWallet';

export function makeWagmiConfig(cfg: PublicConfig) {
  const chain = chainOf(cfg);
  const connectors: CreateConnectorFn[] = [injected({ shimDisconnect: true })];
  if (cfg.devWallet) {
    const provider = devWalletProvider(chain);
    connectors.push(injected({ target: () => ({ id: DEV_WALLET_ID, name: 'Dev wallet (anvil #2)', provider }), shimDisconnect: true }));
  }
  return createConfig({
    chains: [chain],
    connectors,
    transports: { [chain.id]: http(cfg.rpcUrl) },
    pollingInterval: 1_000,
    ssr: true,
  });
}
