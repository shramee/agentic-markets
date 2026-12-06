// MemberService: Member names for the marketplace.
//
// Human Member names: a name under the parent that belongs to the console
// owner who claimed it, held by and resolving to their Member key, with a
// `mist.receive` record that pays their Treasury. One name per owner. The
// browser derives the Member key and signs the claim with it, so the server
// never sees a secret and writes ENS only for a key whose holder asked.
//
// Bindings: Member names are bound to their acting addresses on the Hedera
// MemberRegistry. Only the app's operator (the ENS operator key, which holds
// the registry's operator role on Hedera too) writes it, and only for a
// registered name whose ENS `addr` on Sepolia is the address being bound.
import 'server-only';
import { encodeFunctionData, getAddress, isAddressEqual, parseAbi, verifyMessage, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { memberClaimMessage } from '../../shared/member-claim';
import { namehash } from '../../shared/names';
import { MIST_RECEIVE_KEY, encodeReceive } from '../../shared/receive';
import { mistChain, sendFrom } from '../chain';
import { db, now, type MemberNameRow } from '../db';
import { env } from '../env';
import { EnsService, type Resolved } from './ens';
import { MarketError } from './market';

const registryAbi = parseAbi([
  'function bind(bytes32 namehash, address account)',
  'function addressOf(bytes32 namehash) view returns (address)',
  'function operator() view returns (address)',
]);

export interface ClaimInput {
  ownerHash: string;
  label: string;
  /** The Member key's address, derived in the browser from the MIST secret. */
  member: Hex;
  /** The Treasury's MIST note owner, a decimal field element. */
  owner: string;
  /** The Treasury's X-Wing inbox public key. */
  inbox: Hex;
  /** The Member key's signature over `memberClaimMessage`. */
  signature: Hex;
}

export interface Binding {
  name: string;
  address: Hex;
  /** The Hedera transaction that bound it; null when the registry already held this address. */
  txHash: Hex | null;
}

/**
 * What binding `name` takes. `resolved` is the name's ENS state, `wanted` the
 * address the caller asks to bind (the resolved one when omitted) and
 * `current` the registry's address for it. Throws unless the name is a
 * registered Member name whose ENS `addr` is the address to bind.
 */
export function bindPlan(
  name: string,
  resolved: Resolved | null,
  wanted: Hex | null,
  current: Hex | null,
): { action: 'bind' | 'keep'; address: Hex } {
  if (!resolved || !resolved.managed) throw new MarketError(404, `${name} is not a registered Member name.`);
  if (!resolved.address) throw new MarketError(409, `${name} has no address record on ENS, so it cannot be bound.`);
  if (wanted && !isAddressEqual(wanted, resolved.address)) {
    throw new MarketError(409, `${name} resolves to ${resolved.address}, not ${wanted}: it is not bound.`);
  }
  return { action: current && isAddressEqual(current, resolved.address) ? 'keep' : 'bind', address: resolved.address };
}

const registry = () => env().market?.registry ?? null;
const operator = () => {
  const key = env().ens?.operatorKey;
  if (!key) throw new MarketError(404, 'ENS is not configured on this server.');
  return privateKeyToAccount(key);
};

/** The address bound to `name` on the registry, or null when it is unbound. */
async function addressOf(name: string): Promise<Hex | null> {
  const address = registry();
  if (!address) return null;
  const bound = await mistChain().publicClient.readContract({ address, abi: registryAbi, functionName: 'addressOf', args: [namehash(name)] });
  return /^0x0+$/.test(bound) ? null : bound;
}

/** Names found bound stay bound: the registry never unbinds. */
const boundNames = new Set<string>();
const unboundAt = new Map<string, number>();
const RECHECK_MS = 10_000;

const binding = new Map<string, Promise<Binding>>();
let operatorChecked = false;

async function run(name: string, wanted: Hex | null): Promise<Binding> {
  const registryAddress = registry();
  if (!registryAddress) throw new MarketError(404, 'The marketplace is not deployed on this server.');
  const account = operator();
  const [resolved, current] = await Promise.all([EnsService.resolve(name), addressOf(name)]);
  const plan = bindPlan(name, resolved, wanted, current);
  if (plan.action === 'keep') {
    boundNames.add(name);
    return { name, address: plan.address, txHash: null };
  }
  if (!operatorChecked) {
    const onChain = await mistChain().publicClient.readContract({ address: registryAddress, abi: registryAbi, functionName: 'operator' });
    if (!isAddressEqual(onChain, account.address)) throw new MarketError(500, `${account.address} is not the MemberRegistry's operator.`);
    operatorChecked = true;
  }
  const { hash } = await sendFrom(account, {
    to: registryAddress,
    data: encodeFunctionData({ abi: registryAbi, functionName: 'bind', args: [namehash(name), plan.address] }),
  });
  boundNames.add(name);
  // A late import: the indexer's imports lead back to this file.
  (await import('./market-indexer')).MarketIndexer.forget(namehash(name));
  return { name, address: plan.address, txHash: hash ?? null };
}

export const MemberService = {
  forOwner(ownerHash: string): MemberNameRow | undefined {
    return db().prepare('SELECT * FROM member_names WHERE owner_hash = ?').get(ownerHash) as MemberNameRow | undefined;
  },

  /**
   * Register `<label>.<parent>` to the Member key and record it for the owner,
   * once the Member key's signature checks out. A name or key another owner
   * holds is refused before ENS is touched. A claim whose records did not land
   * resumes when repeated with the same label and key.
   */
  async claim(input: ClaimInput): Promise<MemberNameRow> {
    const e = env();
    const label = input.label.toLowerCase();
    const member = getAddress(input.member);
    const message = memberClaimMessage({ label, chainId: e.chainId, owner: input.owner, inbox: input.inbox, consoleOwner: input.ownerHash });
    if (!(await verifyMessage({ address: member, message, signature: input.signature }).catch(() => false))) {
      throw new Error('The Member key did not sign this claim.');
    }
    const have = MemberService.forOwner(input.ownerHash);
    if (have) throw new Error(`You already have ${have.name}.`);
    const heldBy = db().prepare('SELECT owner_hash FROM member_names WHERE name = ? OR member_address = ?').get(`${label}.${EnsService.parent()}`, member) as
      | { owner_hash: string }
      | undefined;
    if (heldBy) throw new Error(`${label}.${EnsService.parent()} or its Member key already belongs to another account.`);
    const name = await EnsService.register(label, member, {
      [MIST_RECEIVE_KEY]: encodeReceive({ chainId: e.chainId, reserve: e.book.reserve, owner: input.owner, inbox: input.inbox }),
    });
    const row: MemberNameRow = { name, owner_hash: input.ownerHash, member_address: member, created_at: now() };
    db().prepare('INSERT INTO member_names (name, owner_hash, member_address, created_at) VALUES (?, ?, ?, ?)').run(row.name, row.owner_hash, row.member_address, row.created_at);
    return row;
  },

  /** True when this server can bind: ENS is on and a MemberRegistry is deployed. */
  enabled: () => !!registry() && !!env().ens,

  /** The address a Member name is bound to on Hedera, or null. */
  addressOf,

  /** Which of `names` are bound, reading the registry for those not yet known to be. */
  async bound(names: string[]): Promise<Set<string>> {
    const found = new Set<string>();
    await Promise.all(
      [...new Set(names)].map(async (name) => {
        if (boundNames.has(name)) return found.add(name);
        if (Date.now() - (unboundAt.get(name) ?? 0) < RECHECK_MS) return;
        if (await addressOf(name)) {
          boundNames.add(name);
          found.add(name);
        } else {
          unboundAt.set(name, Date.now());
        }
      }),
    );
    return found;
  },

  /**
   * Bind `name` to its ENS address (or to `address`, refused unless that is the
   * address it resolves to). Writes only when the registry differs, so a repeat
   * costs no transaction and a rebind after an ENS `addr` change writes the new one.
   */
  bind(name: string, address?: Hex): Promise<Binding> {
    const key = `${name}|${address ?? ''}`;
    let pending = binding.get(key);
    if (!pending) {
      pending = run(name, address ?? null).finally(() => binding.delete(key));
      binding.set(key, pending);
    }
    return pending;
  },
};
