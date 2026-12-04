// EnsService: subnames under ENS_PARENT_NAME live on the operator-gated
// resolver at ENS_RESOLVER_ADDRESS, which this server writes with
// ENS_OPERATOR_KEY. Any other .eth name resolves through the ENS chain's
// Universal Resolver.
import 'server-only';
import { createPublicClient, createWalletClient, defineChain, http, parseAbi, zeroAddress, zeroHash, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { namehash, normalizeName, subname, validLabel } from '@/lib/shared/names';
import { MIST_RECEIVE_KEY, REVIEWS_KEY, decodeReceive, decodeReviews, type MistReceive, type Review } from '@/lib/shared/receive';
import { env } from '../env';

const resolverAbi = parseAbi([
  'function registerSubname(bytes32 parent, string label, address a, string[] keys, string[] values) returns (bytes32)',
  'function setText(bytes32 node, string key, string value)',
  'function setAddr(bytes32 node, address a)',
  'function addr(bytes32 node) view returns (address)',
  'function text(bytes32 node, string key) view returns (string)',
  'function parentOf(bytes32 node) view returns (bytes32)',
]);

export interface Resolved {
  name: string;
  address: Hex | null;
  mistReceive: MistReceive | null;
  reviews: Review[];
  /** True for subnames this app's operator manages. */
  managed: boolean;
}

let clients: ReturnType<typeof make> | undefined;
function make() {
  const e = env().ens;
  const chain = defineChain({
    id: e.chainId,
    name: e.chainId === 11155111 ? 'Sepolia' : `ENS chain ${e.chainId}`,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [e.rpcUrl] } },
    contracts:
      e.chainId === 11155111
        ? { ensUniversalResolver: { address: '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe' } }
        : undefined,
  });
  const account = privateKeyToAccount(e.operatorKey);
  return {
    chain,
    pub: createPublicClient({ chain, transport: http(e.rpcUrl) }),
    wallet: createWalletClient({ chain, transport: http(e.rpcUrl), account }),
  };
}
const ens = () => (clients ??= make());

let writes: Promise<unknown> = Promise.resolve();
/** One operator write at a time, so nonces never race. */
function write(fn: () => Promise<Hex>): Promise<Hex> {
  const next = writes.catch(() => {}).then(async () => {
    const hash = await fn();
    const r = await ens().pub.waitForTransactionReceipt({ hash });
    if (r.status === 'reverted') throw new Error(`ENS write reverted: ${hash}`);
    return hash;
  });
  writes = next;
  return next;
}

const parentNode = () => namehash(env().ens.parent);
const isManaged = (name: string) => name.endsWith(`.${env().ens.parent}`) && validLabel(name.slice(0, -env().ens.parent.length - 1));

export const EnsService = {
  parent: () => env().ens.parent,

  async isTaken(label: string): Promise<boolean> {
    const node = namehash(subname(label, env().ens.parent));
    const parent = await ens().pub.readContract({ address: env().ens.resolver, abi: resolverAbi, functionName: 'parentOf', args: [node] });
    return parent !== zeroHash;
  },

  /** Register `<label>.<parent>` with its address and text records. */
  async register(label: string, address: Hex, texts: Record<string, string>): Promise<string> {
    if (!validLabel(label)) throw new Error('Names are 3–32 characters: a-z, 0-9 and inner hyphens.');
    if (await EnsService.isTaken(label)) throw new Error(`${subname(label, env().ens.parent)} is taken.`);
    const keys = Object.keys(texts);
    await write(() =>
      ens().wallet.writeContract({
        address: env().ens.resolver,
        abi: resolverAbi,
        functionName: 'registerSubname',
        args: [parentNode(), label, address, keys, keys.map((k) => texts[k])],
      }),
    );
    return subname(label, env().ens.parent);
  },

  async setText(name: string, key: string, value: string): Promise<Hex> {
    if (!isManaged(name)) throw new Error(`${name} is not managed here.`);
    return write(() =>
      ens().wallet.writeContract({ address: env().ens.resolver, abi: resolverAbi, functionName: 'setText', args: [namehash(name), key, value] }),
    );
  },

  async resolve(input: string): Promise<Resolved | null> {
    const name = normalizeName(input);
    if (!name) return null;
    if (isManaged(name)) {
      const node = namehash(name);
      const read = (functionName: 'addr' | 'parentOf') =>
        ens().pub.readContract({ address: env().ens.resolver, abi: resolverAbi, functionName, args: [node] });
      const text = (key: string) =>
        ens().pub.readContract({ address: env().ens.resolver, abi: resolverAbi, functionName: 'text', args: [node, key] });
      const [parent, address, receive, reviews] = await Promise.all([read('parentOf'), read('addr'), text(MIST_RECEIVE_KEY), text(REVIEWS_KEY)]);
      if (parent === zeroHash) return null;
      return {
        name,
        address: address === zeroAddress ? null : (address as Hex),
        mistReceive: decodeReceive(receive),
        reviews: decodeReviews(reviews),
        managed: true,
      };
    }
    // Names outside the parent: through the Universal Resolver, where the chain has one.
    try {
      const [address, receive, reviews] = await Promise.all([
        ens().pub.getEnsAddress({ name }),
        ens().pub.getEnsText({ name, key: MIST_RECEIVE_KEY }),
        ens().pub.getEnsText({ name, key: REVIEWS_KEY }),
      ]);
      if (!address && !receive) return null;
      return { name, address: address ?? null, mistReceive: decodeReceive(receive), reviews: decodeReviews(reviews), managed: false };
    } catch {
      return null;
    }
  },

  /** Append a review to `text("agent.reviews")`, keeping the latest 50. */
  async appendReview(name: string, review: Review): Promise<Review[]> {
    const current = await EnsService.resolve(name);
    if (!current?.managed) throw new Error(`${name} is not an agent name managed here.`);
    const reviews = [...current.reviews, review].slice(-50);
    await EnsService.setText(current.name, REVIEWS_KEY, JSON.stringify(reviews));
    return reviews;
  },
};
