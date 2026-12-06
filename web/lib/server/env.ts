import 'server-only';
import path from 'node:path';
import type { Hex } from 'viem';
import type { PublicConfig } from '@/lib/shared/config';

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set: run scripts/dev.sh up, or fill web/.env.local`);
  return v;
}

const opt = (name: string, fallback: string) => process.env[name] || fallback;

let cached: ReturnType<typeof read> | undefined;

/** ENS is on when its RPC, parent name, registry, resolver and operator key are all set. */
function readEns() {
  const names = ['SEPOLIA_RPC_URL', 'ENS_PARENT_NAME', 'ENS_REGISTRY_ADDRESS', 'ENS_RESOLVER_ADDRESS', 'ENS_OPERATOR_KEY'];
  if (!names.every((n) => process.env[n])) return null;
  return {
    rpcUrl: need('SEPOLIA_RPC_URL'),
    chainId: Number(opt('ENS_CHAIN_ID', '11155111')),
    parent: need('ENS_PARENT_NAME'),
    /** The parent's `UserRegistry`, which issues its subnames. */
    registry: need('ENS_REGISTRY_ADDRESS') as Hex,
    /** The `PermissionedResolver` holding the subnames' records. */
    resolver: need('ENS_RESOLVER_ADDRESS') as Hex,
    operatorKey: need('ENS_OPERATOR_KEY') as Hex,
  };
}

/** ENS settings, or an error for routes that need them. */
export function ensEnv() {
  const ens = env().ens;
  if (!ens) throw Object.assign(new Error('ENS is not configured on this server.'), { status: 404 });
  return ens;
}

/** The marketplace contracts the indexer reads, or an error for routes that need them. */
export function marketEnv() {
  const m = env().market;
  if (!m) throw Object.assign(new Error('The marketplace is not configured on this server.'), { status: 404 });
  return m;
}

function readMarket() {
  if (!process.env.MARKET_ESCROW_ADDRESS || !process.env.MARKET_REGISTRY_ADDRESS) return null;
  return {
    escrow: need('MARKET_ESCROW_ADDRESS') as Hex,
    registry: need('MARKET_REGISTRY_ADDRESS') as Hex,
    startBlock: BigInt(opt('MARKET_START_BLOCK', '0')),
    /** Blocks per `eth_getLogs` page; Hedera's JSON-RPC relay caps the span of one query. */
    logPageBlocks: BigInt(opt('MARKET_LOG_PAGE_BLOCKS', '1000')),
    /** The parent of Member names, so a bare label names a Member. */
    memberParent: process.env.ENS_PARENT_NAME || null,
    /** The Committee's Hedera account and the EVM address the Escrow knows it by. */
    committee:
      process.env.MARKET_COMMITTEE_ACCOUNT && process.env.MARKET_COMMITTEE_ADDRESS
        ? { account: need('MARKET_COMMITTEE_ACCOUNT'), address: need('MARKET_COMMITTEE_ADDRESS') as Hex }
        : null,
  };
}

function read() {
  const chainId = Number(opt('MIST_CHAIN_ID', '296'));
  return {
    rpcUrl: need('HEDERA_RPC_URL'),
    chainId,
    chainName: opt('MIST_CHAIN_NAME', chainId === 296 ? 'Hedera Testnet' : chainId === 31337 ? 'Anvil' : `Chain ${chainId}`),
    nativeSymbol: opt('NATIVE_SYMBOL', chainId === 296 ? 'HBAR' : 'ETH'),
    explorerUrl: process.env.EXPLORER_URL || (chainId === 296 ? 'https://hashscan.io/testnet' : null),
    startBlock: BigInt(opt('MIST_START_BLOCK', '0')),
    book: {
      chamber: need('MIST_CHAMBER_ADDRESS') as Hex,
      registrar: need('MIST_REGISTRAR_ADDRESS') as Hex,
      reserve: need('MIST_RESERVE_ADDRESS') as Hex,
      token: need('USDC_ADDRESS') as Hex,
      verifier: opt('MIST_VERIFIER_ADDRESS', '0x0000000000000000000000000000000000000000') as Hex,
    },
    relayerKey: need('GAS_RELAYER_KEY') as Hex,
    reserveAdminKey: need('RESERVE_ADMIN_KEY') as Hex,
    relay: {
      router: need('RELAY_ROUTER_ADDRESS') as Hex,
      quoter: need('UNISWAP_QUOTER_ADDRESS') as Hex,
      /** Gas the relayer allows a relayed spend; Hedera charges at least 80% of it. */
      gasLimit: BigInt(opt('RELAY_GAS_LIMIT', '2000000')),
      /** Gas the relayer allows a private send, which a fee withdrawal pays for. */
      privateSendGasLimit: BigInt(opt('PRIVATE_SEND_GAS_LIMIT', '1200000')),
      /** The relayer's cut on top of its max gas cost. */
      cutBps: Number(opt('RELAYER_CUT_BPS', '1000')),
      slippageBps: Number(opt('SWAP_SLIPPAGE_BPS', '100')),
      /** Native gas bought for an agent when it is funded, in display units. */
      agentGas: opt('AGENT_GAS', '2'),
      /** Native gas bought for a one-time Customer key when it is funded, in display units. */
      customerGas: opt('CUSTOMER_GAS', '2'),
    },
    /** Decimals of native value inside the EVM: Hedera's tinybars are 8, while its RPC speaks 18. */
    nativeEvmDecimals: Number(opt('NATIVE_EVM_DECIMALS', chainId === 295 || chainId === 296 ? '8' : '18')),
    ens: readEns(),
    market: readMarket(),
    keySecret: need('KEY_ENCRYPTION_SECRET'),
    x402PayTo: (process.env.X402_PAY_TO || null) as Hex | null,
    databasePath: opt('DATABASE_PATH', path.resolve(process.cwd(), '.data/agents.db')),
    devWallet: process.env.DEV_WALLET === 'true',
    mcpServerPath: opt('MCP_SERVER_PATH', path.resolve(process.cwd(), '../mcp/dist/index.js')),
    publicUrl: opt('PUBLIC_URL', 'http://localhost:3000'),
  };
}

export function env() {
  return (cached ??= read());
}

/** Everything the browser needs, with the token's details read from chain. */
export async function publicConfig(): Promise<PublicConfig> {
  const e = env();
  const { tokenInfo } = await import('./chain');
  return {
    token: await tokenInfo(),
    chainId: e.chainId,
    chainName: e.chainName,
    rpcUrl: e.rpcUrl,
    nativeSymbol: e.nativeSymbol,
    explorerUrl: e.explorerUrl,
    startBlock: e.startBlock.toString(),
    book: e.book,
    ensParent: e.ens?.parent ?? null,
    devWallet: e.devWallet,
    agentGas: e.relay.agentGas,
    market: e.market,
    customerGas: e.relay.customerGas,
    mcp: { serverPath: e.mcpServerPath, apiUrl: e.publicUrl },
  };
}
