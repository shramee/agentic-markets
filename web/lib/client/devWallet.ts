// A browser wallet for the dev chain: an EIP-1193 provider that signs with a
// local key (anvil account #2) and sends signed transactions to the RPC. It
// behaves like an injected wallet, so the console runs one code path for both.
import { createWalletClient, hexToBigInt, http, numberToHex, type Chain, type EIP1193Provider, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

/** anvil dev account #2. Public, test-only key. */
const DEV_KEY = '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a';

type Listener = (...args: unknown[]) => void;

export function devWalletProvider(chain: Chain): EIP1193Provider {
  const account = privateKeyToAccount(DEV_KEY);
  const wallet = createWalletClient({ account, chain, transport: http(chain.rpcUrls.default.http[0]) });
  const listeners = new Map<string, Set<Listener>>();
  const emit = (event: string, ...args: unknown[]) => listeners.get(event)?.forEach((l) => l(...args));
  let rpcId = 0;
  // Like a real wallet, accounts are exposed only after the user connects.
  const KEY = 'devWallet.connected';
  const connected = () => typeof localStorage !== 'undefined' && localStorage.getItem(KEY) === '1';

  const rpc = async (method: string, params: unknown) => {
    const res = await fetch(chain.rpcUrls.default.http[0], {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params: params ?? [] }),
    });
    const body = await res.json();
    if (body.error) throw Object.assign(new Error(body.error.message), { code: body.error.code });
    return body.result;
  };

  const request = async ({ method, params }: { method: string; params?: unknown }) => {
    const p = (params ?? []) as unknown[];
    switch (method) {
      case 'eth_requestAccounts':
        localStorage.setItem(KEY, '1');
        return [account.address];
      case 'eth_accounts':
        return connected() ? [account.address] : [];
      case 'eth_chainId':
        return numberToHex(chain.id);
      case 'wallet_switchEthereumChain': {
        const id = Number((p[0] as { chainId: Hex }).chainId);
        if (id !== chain.id) throw Object.assign(new Error(`The dev wallet only runs on chain ${chain.id}.`), { code: 4902 });
        return null;
      }
      case 'wallet_addEthereumChain':
        return null;
      case 'wallet_requestPermissions':
      case 'wallet_getPermissions':
        return [{ parentCapability: 'eth_accounts' }];
      case 'wallet_revokePermissions':
        localStorage.removeItem(KEY);
        emit('accountsChanged', []);
        return null;
      case 'personal_sign':
        return account.signMessage({ message: { raw: p[0] as Hex } });
      case 'eth_signTypedData_v4': {
        const typed = JSON.parse(p[1] as string);
        return account.signTypedData(typed);
      }
      case 'eth_sendTransaction': {
        const tx = p[0] as { to: Hex; data?: Hex; value?: Hex; gas?: Hex };
        return wallet.sendTransaction({
          to: tx.to,
          data: tx.data,
          value: tx.value ? hexToBigInt(tx.value) : undefined,
          gas: tx.gas ? hexToBigInt(tx.gas) : undefined,
        });
      }
      default:
        return rpc(method, params);
    }
  };

  return {
    request,
    on: (event: string, l: Listener) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(l);
    },
    removeListener: (event: string, l: Listener) => listeners.get(event)?.delete(l),
  } as unknown as EIP1193Provider;
}
