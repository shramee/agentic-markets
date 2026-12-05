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

/**
 * Sign one transaction and send it until the node takes it. A rate limit
 * resends the same bytes (viem never retries a send); a nonce race with
 * another user of the key signs it again with a fresh nonce.
 */
async function send(to: Hex, data: Hex): Promise<Hex> {
  const { wallet } = ens();
  for (let signed = 0; ; signed++) {
    const serializedTransaction = await wallet.signTransaction(await wallet.prepareTransactionRequest({ to, data }));
    for (let sent = 0; ; sent++) {
      try {
        return await wallet.sendRawTransaction({ serializedTransaction });
      } catch (err) {
        const message = (err as Error).message;
        if (/already known/i.test(message)) return keccak256(serializedTransaction);
        if (RATE_LIMITED.test(message) && sent < 8) {
          await sleep(1000 * (sent + 1));
          continue;
        }
        if (NONCE_RACE.test(message)) {
          // The nonce may be gone because this very transaction landed.
          const hash = keccak256(serializedTransaction);
          if (await ens().pub.getTransactionReceipt({ hash }).catch(() => null)) return hash;
          if (signed < 4) break;
        }
        throw err;
      }
    }
    await sleep(3000);
  }
}

let writes: Promise<unknown> = Promise.resolve();
/** One operator write at a time, so nonces never race inside this server. */
function write(to: Hex, data: Hex): Promise<Hex> {
  const next = writes.catch(() => {}).then(async () => {
    const hash = await send(to, data);
    const r = await ens().pub.waitForTransactionReceipt({ hash });
    if (r.status === 'reverted') throw new Error(`ENS write reverted: ${hash}`);
    return hash;
  });
  writes = next;
  return next;
}

/**
 * What registering a label for `owner` takes, given the registry's state.
 * A name already held by `owner` is a registration whose records did not
 * land: it resumes with the records alone. A reserved name has no holder to
 * match, so it never resumes.
 */
export function registerPlan(owner: Hex | null, taken: boolean, holder: Hex | null): 'register' | 'records' | 'taken' {
  if (!taken) return 'register';
  return owner && holder && isAddressEqual(owner, holder) ? 'records' : 'taken';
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
   * Register `<label>.<parent>` and write its records. With an owner, the name
   * is an ERC-1155 token held by that address and its `addr` record points at
   * it, and a call for a name the owner already holds writes only the records.
   * Without one, the name is reserved: no holder and no `addr` record. The
   * records write is retried within the call, since only an owned name resumes.
   */
  async register(label: string, owner: Hex | null, texts: Record<string, string>): Promise<string> {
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
          args: [label, owner ?? zeroAddress, zeroAddress, e.resolver, owner ? OWNER_ROLES : 0n, NEVER_EXPIRES],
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
