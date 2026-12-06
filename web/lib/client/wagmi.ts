import { cookieStorage, createConfig, createStorage, http, type CreateConnectorFn } from 'wagmi';
import { injected } from 'wagmi/connectors';
import { chainOf, type PublicConfig } from '@/lib/shared/config';
import { devWalletProvider } from './devWallet';

export const DEV_WALLET_ID = 'devWallet';

// One config for the server and the browser. Its state lives in a cookie, so
// the server renders the connected wallet and the page loads without a flash.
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
    pollingInterval: 5_000,
    storage: createStorage({ storage: cookieStorage }),
    ssr: true,
  });
}

declare module 'wagmi' {
  interface Register {
    config: ReturnType<typeof makeWagmiConfig>;
  }
}
