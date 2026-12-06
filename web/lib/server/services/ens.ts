// EnsService: Member names are `<label>.<parent>` on Sepolia ENSv2. The
// parent's UserRegistry (ENS_REGISTRY_ADDRESS) issues each one as an ERC-1155
// token owned by the Member's acting address, and the PermissionedResolver
// (ENS_RESOLVER_ADDRESS) holds its `addr` and `mist.receive` records. The
// operator (ENS_OPERATOR_KEY) holds the registry's registrar role and the
// resolver's address and text setter roles. Every name resolves through
// UniversalResolverV2.
import 'server-only';
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  http,
  isAddressEqual,
  keccak256,
  parseAbi,
  stringToBytes,
  zeroAddress,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { dnsEncode, normalizeName, subname, validLabel } from '../../shared/names';
import { MIST_RECEIVE_KEY, decodeReceive, type MistReceive } from '../../shared/receive';
import { ensEnv } from '../env';

// ensdomains/contracts-v2@5026725: PermissionedRegistry and PermissionedResolver.
const registryAbi = parseAbi([
  'function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256)',
  'function getStatus(uint256 anyId) view returns (uint8)',
  'function findOwner(string label) view returns (address)',
]);
const resolverAbi = parseAbi([
  'function setAddress(bytes name, uint256 coinType, bytes addressBytes)',
  'function setText(bytes name, string key, string value)',
  'function multicall(bytes[] calls) returns (bytes[])',
]);

/** Sepolia's UniversalResolverV2 (docs.ens.domains/learn/deployments). */
export const UNIVERSAL_RESOLVER_V2 = '0x24e1d8e068620b647ca097f961a61055f4f42d72';

// RegistryRolesLib: a role's admin sits 128 bits above it.
const ROLE_SET_SUBREGISTRY = 1n << 20n;
const ROLE_SET_RESOLVER = 1n << 24n;
const ROLE_CAN_TRANSFER = 1n << 28n;
const admin = (role: bigint) => role << 128n;
/** The roles the ETHRegistrar grants a .eth owner: subregistry, resolver and transfer, with their admins. */
export const OWNER_ROLES =
  ROLE_SET_SUBREGISTRY | admin(ROLE_SET_SUBREGISTRY) | ROLE_SET_RESOLVER | admin(ROLE_SET_RESOLVER) | admin(ROLE_CAN_TRANSFER);
const NEVER_EXPIRES = 2n ** 64n - 1n;
const COIN_ETH = 60n;
/** IPermissionedRegistry.Status.AVAILABLE; RESERVED and REGISTERED are taken. */
const AVAILABLE = 0;

/** A label's id in a PermissionedRegistry (LibLabel.id). */
export const labelId = (label: string) => BigInt(keccak256(stringToBytes(label)));

/** Resolver calls that write a name's records: `addr` when it has an address, then each text. */
export function recordCalls(name: string, address: Hex | null, texts: Record<string, string>): Hex[] {
  const dns = dnsEncode(name);
  const calls: Hex[] = [];
  if (address) calls.push(encodeFunctionData({ abi: resolverAbi, functionName: 'setAddress', args: [dns, COIN_ETH, address] }));
  for (const [key, value] of Object.entries(texts)) {
    calls.push(encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, key, value] }));
  }
  return calls;
}

export interface Resolved {
  name: string;
  address: Hex | null;
  mistReceive: MistReceive | null;
  /** True for subnames this app's operator manages. */
  managed: boolean;
  /** The ERC-1155 holder of a managed subname; null when it is reserved or not managed here. */
  owner: Hex | null;
}

let clients: ReturnType<typeof make> | undefined;
function make() {
  const e = ensEnv();
  const chain = defineChain({
    id: e.chainId,
    name: e.chainId === 11155111 ? 'Sepolia' : `ENS chain ${e.chainId}`,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [e.rpcUrl] } },
    contracts: e.chainId === 11155111 ? { ensUniversalResolver: { address: UNIVERSAL_RESOLVER_V2 } } : undefined,
  });
  const account = privateKeyToAccount(e.operatorKey);
  // Public Sepolia RPCs rate-limit bursts: back off for up to about a minute.
  const transport = http(e.rpcUrl, { retryCount: 7, retryDelay: 500 });
  return {
    pub: createPublicClient({ chain, transport }),
    wallet: createWalletClient({ chain, transport, account }),
  };
}
const ens = () => (clients ??= make());

const RATE_LIMITED = /rate limit|exceeds defined limit|status: 429/i;
const NONCE_RACE = /nonce too low|replacement transaction underpriced/i;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface Fees {
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}

/**
 * Fee caps that keep a transaction includable while the base fee moves: twice
 * the latest base fee plus the tip. A replacement beats the fees of the
 * transaction it replaces by 25%, above the nodes' 10% minimum.
 */
export function feeCaps(baseFee: bigint, tip: bigint, replacing?: Fees): Fees {
  const maxPriorityFeePerGas = tip > 0n ? tip : 1n;
  const fees = { maxPriorityFeePerGas, maxFeePerGas: 2n * baseFee + maxPriorityFeePerGas };
  if (!replacing) return fees;
  const bump = (v: bigint) => (v * 125n) / 100n + 1n;
  const most = (a: bigint, b: bigint) => (a > b ? a : b);
  return {
    maxPriorityFeePerGas: most(fees.maxPriorityFeePerGas, bump(replacing.maxPriorityFeePerGas)),
    maxFeePerGas: most(fees.maxFeePerGas, bump(replacing.maxFeePerGas)),
  };
}

async function quoteFees(replacing?: Fees): Promise<Fees> {
  const [block, tip] = await Promise.all([ens().pub.getBlock(), ens().pub.estimateMaxPriorityFeePerGas()]);
  return feeCaps(block.baseFeePerGas ?? 0n, tip, replacing);
}

/**
 * Sign one transaction at `fees` and send it until the node takes it. A rate
 * limit resends the same bytes (viem never retries a send); a nonce race with
 * another user of the key signs it again with a fresh nonce, unless the nonce
 * is fixed, which makes the send a replacement of one already sent.
 */
async function send(to: Hex, data: Hex, fees: Fees, fixedNonce?: number): Promise<{ hash: Hex; nonce: number }> {
  const { wallet } = ens();
  for (let signed = 0; ; signed++) {
    const request = await wallet.prepareTransactionRequest({ to, data, ...fees, nonce: fixedNonce });
    const serializedTransaction = await wallet.signTransaction(request);
    const nonce = request.nonce as number;
    for (let sent = 0; ; sent++) {
      try {
        return { hash: await wallet.sendRawTransaction({ serializedTransaction }), nonce };
      } catch (err) {
        const message = (err as Error).message;
        if (/already known/i.test(message)) return { hash: keccak256(serializedTransaction), nonce };
        if (RATE_LIMITED.test(message) && sent < 8) {
          await sleep(1000 * (sent + 1));
          continue;
        }
        if (NONCE_RACE.test(message) && fixedNonce === undefined) {
          // The nonce may be gone because this very transaction landed.
          const hash = keccak256(serializedTransaction);
          if (await ens().pub.getTransactionReceipt({ hash }).catch(() => null)) return { hash, nonce };
          if (signed < 4) break;
        }
        throw err;
      }
    }
    await sleep(3000);
  }
}

const CONFIRM_MS = 60_000;
const MAX_REPLACEMENTS = 4;

/** The receipt of the first of `hashes` that landed, if any. */
async function landed(hashes: Hex[]) {
  for (const hash of hashes) {
    const r = await ens().pub.getTransactionReceipt({ hash }).catch(() => null);
    if (r) return r;
  }
  return null;
}

let writes: Promise<unknown> = Promise.resolve();
/**
 * One operator write at a time, so nonces never race inside this server. A
 * transaction that does not confirm within a minute (the base fee rose past
 * its cap) is replaced at the same nonce with higher fees.
 */
function write(to: Hex, data: Hex): Promise<Hex> {
  const next = writes.catch(() => {}).then(async () => {
    const hashes: Hex[] = [];
    let fees = await quoteFees();
    let nonce: number | undefined;
    for (let i = 0; ; i++) {
      try {
        const sent = await send(to, data, fees, nonce);
        nonce = sent.nonce;
        hashes.push(sent.hash);
      } catch (err) {
        // Fine for a replacement the node refuses as underpriced or whose nonce is gone because an earlier send landed.
        if (nonce === undefined || !NONCE_RACE.test((err as Error).message)) throw err;
      }
      let r = await landed(hashes);
      if (!r) {
        r = await ens()
          .pub.waitForTransactionReceipt({ hash: hashes[hashes.length - 1], timeout: CONFIRM_MS })
          .catch((e: Error) => {
            if (e.name === 'WaitForTransactionReceiptTimeoutError') return null;
            throw e;
          });
        r ??= await landed(hashes);
      }
      if (r) {
        if (r.status === 'reverted') throw new Error(`ENS write reverted: ${r.transactionHash}`);
        return r.transactionHash;
      }
      if (i >= MAX_REPLACEMENTS) throw new Error(`ENS write did not confirm after ${hashes.length} sends: ${hashes.join(', ')}`);
      fees = await quoteFees(fees);
    }
  });
  writes = next;
  return next;
}

/**
 * What registering a label for `owner` takes, given the registry's state.
 * A name already held by `owner` is a registration whose records did not
 * land: it resumes with the records alone. A reserved name has no holder to
 * match, so it is never resumed or taken over.
 */
export function registerPlan(owner: Hex, taken: boolean, holder: Hex | null): 'register' | 'records' | 'taken' {
  if (!taken) return 'register';
  return holder && isAddressEqual(owner, holder) ? 'records' : 'taken';
}

/** The label of a name directly under the parent, or null. */
function managedLabel(name: string): string | null {
  const parent = ensEnv().parent;
  if (!name.endsWith(`.${parent}`)) return null;
  const label = name.slice(0, -parent.length - 1);
  return validLabel(label) ? label : null;
}

export const EnsService = {
  parent: () => ensEnv().parent,

  /** Registered or reserved in the registry. A free name still resolves through the parent's resolver, so this reads the registry. */
  async isTaken(label: string): Promise<boolean> {
    const status = await ens().pub.readContract({ address: ensEnv().registry, abi: registryAbi, functionName: 'getStatus', args: [labelId(label)] });
    return status !== AVAILABLE;
  },

  /** The subname's ERC-1155 holder, or null when it has none. */
  async owner(label: string): Promise<Hex | null> {
    const owner = await ens().pub.readContract({ address: ensEnv().registry, abi: registryAbi, functionName: 'findOwner', args: [label] });
    return owner === zeroAddress ? null : owner;
  },

  /**
   * Register `<label>.<parent>` and write its records. The name is an ERC-1155
   * token held by `owner`, its `addr` record points at `owner`, and it never
   * expires. A call for a name `owner` already holds writes only the records.
   * The records write is retried within the call.
   */
  async register(label: string, owner: Hex, texts: Record<string, string>): Promise<string> {
    if (!validLabel(label)) throw new Error('Names are 3–32 characters: a-z, 0-9 and inner hyphens.');
    const e = ensEnv();
    const name = subname(label, e.parent);
    const [taken, holder] = await Promise.all([EnsService.isTaken(label), EnsService.owner(label)]);
    const plan = registerPlan(owner, taken, holder);
    if (plan === 'taken') throw new Error(`${name} is taken.`);
    if (plan === 'register') {
      await write(
        e.registry,
        encodeFunctionData({
          abi: registryAbi,
          functionName: 'register',
          args: [label, owner, zeroAddress, e.resolver, OWNER_ROLES, NEVER_EXPIRES],
        }),
      );
    }
    // The setters are operator-only and idempotent, so a repeat is harmless.
    const records = encodeFunctionData({ abi: resolverAbi, functionName: 'multicall', args: [recordCalls(name, owner, texts)] });
    for (let i = 0; ; i++) {
      try {
        await write(e.resolver, records);
        return name;
      } catch (err) {
        if (i >= 2) throw err;
        await sleep(5000);
      }
    }
  },

  async resolve(input: string): Promise<Resolved | null> {
    const name = normalizeName(input);
    if (!name) return null;
    const label = managedLabel(name);
    try {
      const [taken, owner, address, receive] = await Promise.all([
        label ? EnsService.isTaken(label) : false,
        label ? EnsService.owner(label) : null,
        ens().pub.getEnsAddress({ name }),
        ens().pub.getEnsText({ name, key: MIST_RECEIVE_KEY }),
      ]);
      if (label ? !taken : !address && !receive) return null;
      return { name, address: address ?? null, mistReceive: decodeReceive(receive), managed: !!label, owner };
    } catch {
      return null;
    }
  },
};
