'use client';

// One MistClient per connected account, shared through React context, plus
// every console action with its progress stages.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { bytesToHex, encodeFunctionData, erc20Abi, parseAbi, parseUnits, type Hex, type PublicClient } from 'viem';
import { useAccount, useBalance, useConfig, usePublicClient, useReadContract } from 'wagmi';
import { privateKeyToAccount } from 'viem/accounts';
import { signMessage } from 'wagmi/actions';
import { MistClient, ownerOf, type StorageAdapter } from '@mistcash/sdk';
import type { PublicConfig } from '@/lib/shared/config';
import { customerKey as deriveCustomerKey } from '@/lib/shared/customer-key';
import { consoleOwnerId, memberClaimMessage } from '@/lib/shared/member-claim';
import { inboxKeys, open, type Envelope, type MistReceive } from '@/lib/shared/receive';
import { acceptOpening } from '@/lib/shared/wallet';
import type { RelayQuote } from '@/lib/shared/relay';
import { browserChain, quoteRelay, type QuoteFor, type WalletStatus } from './chain';
import { consoleKey, memberAddress, memberKey, mistSecret } from './identity';
import { getProver } from './prover';
import type { SpentStore } from './customer-keys';
import { loadWallet, localStore, saveWallet } from './storage';
import { ME, MistTreasuryService } from './treasury';

/** How often the wallet's own balances are re-read while the console is open. */
const BALANCE_REFRESH_MS = 10_000;

export interface Task {
  label: string;
  stages: string[];
  stage: number;
}

interface Session {
  address: Hex;
  client: MistClient;
  treasury: MistTreasuryService;
  store: StorageAdapter;
  secret: string;
  consoleKey: string;
  /** The Member key's address: what the human's Member name resolves to. */
  member: Hex;
}

export interface MistState {
  config: PublicConfig;
  publicClient: PublicClient;
  address?: Hex;
  unlocked: boolean;
  consoleKey?: string;
  isMember: boolean;
  shielded: bigint;
  publicUsdc: bigint;
  native: bigint;
  backend: string | null;
  /** The caller's Member name and the Member key address it resolves to, once claimed. */
  memberName: string | null;
  /** The address of the Member key derived from the MIST secret. */
  member?: Hex;
  task: Task | null;
  /** What the wallet is doing inside the running task. */
  wallet: WalletStatus;
  error: string | null;
  setError: (e: string | null) => void;
  unlock: () => Promise<void>;
  refresh: () => Promise<void>;
  faucet: () => Promise<void>;
  addToTreasury: (amount: bigint) => Promise<boolean>;
  /** The relayer's terms for a withdrawal, or for the fee withdrawal that pays a private send. */
  quote: (params: QuoteFor) => Promise<RelayQuote>;
  /** Withdraw from the treasury to any address, under `quote`. */
  withdraw: (to: Hex, amount: bigint, quote: RelayQuote) => Promise<Hex | null>;
  treasury?: MistTreasuryService;
  payPrivately: (name: string, receive: MistReceive, amount: bigint, quote: RelayQuote) => Promise<Hex | null>;
  claimMemberName: (label: string) => Promise<boolean>;
  checkInbox: () => Promise<number>;
  /** The private key of this identity's `index`th one-time Customer key. */
  customerKey: (index: number) => Hex;
  /** Remembers the highest spent Customer key index in this browser, per Treasury owner and chain; set once unlocked. */
  keyStore?: SpentStore;
  /** The Member key and the Treasury inbox keys a human Provider signs and opens documents with. */
  memberSigner: () => { memberKey: Hex; inbox: ReturnType<typeof inboxKeys> };
  /** Run `fn` as a task with these stages; `step(label)` moves to a stage. */
  runTask: <T>(label: string, stages: string[], fn: (step: (s: string) => void) => Promise<T>) => Promise<T | null>;
  api: <T>(path: string, init?: RequestInit) => Promise<T>;
}

const MistContext = createContext<MistState | null>(null);

export const JOIN = ['Exchanging keys', 'Registering'];
export const SPEND = ['Proving in your browser', 'Relayer submitting'];

/** The console owner's Member name, or null before they claim one. */
async function fetchMemberName(consoleKey: string): Promise<string | null> {
  const res = await fetch('/api/ens/claim', { headers: { 'x-console-key': consoleKey } });
  const body = (await res.json().catch(() => ({}))) as { name?: string | null; error?: string };
  if (!res.ok) throw new Error(body.error ?? `Could not load your Member name (${res.status}).`);
  return body.name ?? null;
}

export function MistProvider({ config, children }: { config: PublicConfig; children: ReactNode }) {
  const wagmi = useConfig();
  const { address, isConnected } = useAccount();
  // wagmi's client for the deployment's chain: one transport for the whole console.
  const publicClient = usePublicClient({ chainId: config.chainId }) as PublicClient;
  const [wallet, setWallet] = useState<WalletStatus>(null);
  const [session, setSession] = useState<Session>();
  const [task, setTask] = useState<Task | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [backend, setBackend] = useState<string | null>(null);
  const [view, setView] = useState({ isMember: false, shielded: 0n });
  const [memberName, setMemberName] = useState<string | null>(null);
  const taskRef = useRef<Task | null>(null);

  // Start loading the prover as soon as the console mounts.
  useEffect(() => {
    getProver()
      .backend()
      .then((b) => setBackend(b.backend === 'webgpu' ? 'WebGPU' : `CPU${b.fallbackReason ? ` (${b.fallbackReason})` : ''}`))
      .catch((e: Error) => {
        setBackend('unavailable');
        setError(e.message);
      });
  }, []);

  // A different account is a different MIST identity.
  useEffect(() => {
    if (session && (!isConnected || session.address.toLowerCase() !== address?.toLowerCase())) {
      setSession(undefined);
      setMemberName(null);
    }
  }, [address, isConnected, session]);

  // Wallet balances are wagmi queries, shared through the query cache. They are re-read after every
  // console task and every BALANCE_REFRESH_MS while the tab is visible, not on every block.
  const { data: native, refetch: refetchNative } = useBalance({
    address,
    chainId: config.chainId,
    query: { refetchInterval: BALANCE_REFRESH_MS },
  });
  const { data: publicUsdc, refetch: refetchUsdc } = useReadContract({
    address: config.book.token,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: address ? [address] : undefined,
    chainId: config.chainId,
    query: { enabled: !!address, refetchInterval: BALANCE_REFRESH_MS },
  });

  const refresh = useCallback(
    async (s: Session | undefined = session) => {
      if (!address) return;
      const [, , isMember] = await Promise.all([refetchNative(), refetchUsdc(), s ? s.treasury.isMember() : Promise.resolve(false)]);
      setView({ isMember, shielded: s ? s.treasury.getShieldedBalance() : 0n });
    },
    [session, address, refetchNative, refetchUsdc],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const onProgress = useCallback((label: string) => {
    const t = taskRef.current;
    if (!t) return;
    const i = t.stages.indexOf(label);
    if (i >= 0 && i !== t.stage) {
      taskRef.current = { ...t, stage: i };
      setTask(taskRef.current);
    }
  }, []);

  const runTask = useCallback(
    async <T,>(label: string, stages: string[], fn: (step: (s: string) => void) => Promise<T>): Promise<T | null> => {
      setError(null);
      taskRef.current = { label, stages, stage: 0 };
      setTask(taskRef.current);
      try {
        return await fn(onProgress);
      } catch (e) {
        const msg = (e as { shortMessage?: string }).shortMessage ?? (e as Error).message;
        setError(msg);
        return null;
      } finally {
        if (session) await saveWallet(session.client, session.store);
        taskRef.current = null;
        setTask(null);
        await refresh().catch(() => {});
      }
    },
    [onProgress, session, refresh],
  );

  const api = useCallback(
    async <T,>(path: string, init: RequestInit = {}): Promise<T> => {
      const res = await fetch(path, {
        ...init,
        headers: {
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          ...(session ? { 'x-console-key': session.consoleKey } : {}),
          ...init.headers,
        },
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      return body as T;
    },
    [session],
  );

  const unlock = useCallback(async () => {
    if (!address) return setError('Connect a wallet first.');
    setError(null);
    taskRef.current = { label: 'Unlocking your MIST identity', stages: ['Sign the identity message', 'Loading your notes'], stage: 0 };
    setTask(taskRef.current);
    try {
      // Signing needs no particular network, so unlock works before any switch.
      const secret = await mistSecret((message) => signMessage(wagmi, { account: address, message }));
      onProgress('Loading your notes');
      const store = localStore(`mist:${config.chainId}:${config.book.chamber}:${address}`);
      const client = new MistClient({
        book: config.book,
        chainId: config.chainId,
        chain: browserChain({ wagmi, publicClient, account: address, chainId: config.chainId, startBlock: BigInt(config.startBlock), onWallet: setWallet }),
        prover: getProver(),
        store,
        secretOf: () => secret,
        // A `0x` name is a note owner: an address, or a MIST owner field as hex.
        addressOf: (name) => (name.startsWith('0x') ? (name as Hex) : address),
        callbacks: { onProgress },
      });
      await loadWallet(client, store);
      const s: Session = {
        address,
        client,
        store,
        secret,
        consoleKey: consoleKey(secret),
        member: memberAddress(secret),
        treasury: new MistTreasuryService(client, config.book.reserve, secret),
      };
      setMemberName(await fetchMemberName(s.consoleKey));
      // The shielded balance is the loaded notes: show it now, before the slower chain reads.
      setView((v) => ({ ...v, shielded: s.treasury.getShieldedBalance() }));
      setSession(s);
      await refresh(s);
    } catch (e) {
      setError((e as { shortMessage?: string }).shortMessage ?? (e as Error).message);
    } finally {
      taskRef.current = null;
      setTask(null);
    }
  }, [address, wagmi, config, publicClient, onProgress, refresh]);

  // The test token's faucet is open: the wallet mints to itself and pays its own gas.
  const faucet = useCallback(async () => {
    if (!address) return;
    await runTask('Requesting test USDC', [`Minting 100 ${config.token.symbol}`], async () => {
      const chain = browserChain({ wagmi, publicClient, account: address, chainId: config.chainId, startBlock: BigInt(config.startBlock), onWallet: setWallet });
      const data = encodeFunctionData({
        abi: parseAbi(['function faucet(address to, uint256 amount)']),
        functionName: 'faucet',
        args: [address, parseUnits('100', config.token.decimals)],
      });
      await chain.sendTransaction({ to: config.book.token, data });
    });
  }, [address, runTask, wagmi, publicClient, config]);

  const addToTreasury = useCallback(
    async (amount: bigint) =>
      (await runTask('Adding to treasury', [...JOIN, 'Approving', 'Depositing'], async () => {
        if (!session) throw new Error('Unlock your MIST identity first.');
        await session.treasury.addToTreasury(amount);
        return true;
      })) ?? false,
    [session, runTask],
  );

  const quote = useCallback((params: QuoteFor) => quoteRelay(params), []);

  const withdraw = useCallback(
    async (to: Hex, amount: bigint, q: RelayQuote) =>
      runTask('Withdrawing from treasury', [...JOIN, ...SPEND], async () => {
        if (!session) throw new Error('Unlock your MIST identity first.');
        return session.treasury.withdraw(to, amount, q);
      }),
    [session, runTask],
  );

  const payPrivately = useCallback(
    async (name: string, receive: MistReceive, amount: bigint, q: RelayQuote) =>
      runTask(`Paying ${name} privately`, [...JOIN, ...SPEND, 'Sealing to their inbox'], async (step) => {
        if (!session) throw new Error('Unlock your MIST identity first.');
        const { txHash, envelope } = await session.treasury.payPrivately(receive, amount, q);
        step('Sealing to their inbox');
        await api('/api/ens/inbox', { method: 'POST', body: JSON.stringify({ name, envelope }) });
        return txHash;
      }),
    [session, runTask, api],
  );

  const claimMemberName = useCallback(
    async (label: string) =>
      (await runTask('Claiming your Member name', ['Deriving your Member key', 'Writing ENS records'], async (step) => {
        if (!session) throw new Error('Unlock your MIST identity first.');
        const owner = await ownerOf(ME, { secret: session.secret, hash2: session.client.prover.hash2 });
        const inbox = bytesToHex(inboxKeys(session.secret).publicKey);
        const message = memberClaimMessage({ label, chainId: config.chainId, owner, inbox: inbox as Hex, consoleOwner: consoleOwnerId(session.consoleKey) });
        const signature = await privateKeyToAccount(memberKey(session.secret)).signMessage({ message });
        step('Writing ENS records');
        const { name } = await api<{ name: string }>('/api/ens/claim', { method: 'POST', body: JSON.stringify({ label, member: session.member, owner, inbox, signature }) });
        setMemberName(name);
        return true;
      })) ?? false,
    [session, runTask, api, config.chainId],
  );

  const checkInbox = useCallback(async () => {
    if (!session || !memberName) return 0;
    const { envelopes } = await api<{ envelopes: { id: number; envelope: Envelope }[] }>(`/api/ens/inbox/${encodeURIComponent(memberName)}`);
    const { secretKey } = inboxKeys(session.secret);
    let added = 0;
    for (const { envelope } of envelopes) {
      const opening = await open(secretKey, envelope);
      if (opening && (await acceptOpening(session.client, publicClient, ME, opening, BigInt(config.startBlock)))) added++;
    }
    if (added) await saveWallet(session.client, session.store);
    await refresh();
    return added;
  }, [session, memberName, api, publicClient, config.startBlock, refresh]);

  const customerKey = useCallback(
    (index: number) => {
      if (!session) throw new Error('Unlock your MIST identity first.');
      return deriveCustomerKey(session.secret, index);
    },
    [session],
  );

  const memberSigner = useCallback(() => {
    if (!session) throw new Error('Unlock your MIST identity first.');
    return { memberKey: memberKey(session.secret), inbox: inboxKeys(session.secret) };
  }, [session]);

  const value = useMemo<MistState>(
    () => ({
      config,
      publicClient,
      address,
      unlocked: !!session,
      consoleKey: session?.consoleKey,
      treasury: session?.treasury,
      ...view,
      publicUsdc: publicUsdc ?? 0n,
      native: native?.value ?? 0n,
      backend,
      memberName,
      member: session?.member,
      task,
      wallet,
      error,
      setError,
      unlock,
      refresh: () => refresh(),
      faucet,
      addToTreasury,
      quote,
      withdraw,
      payPrivately,
      claimMemberName,
      checkInbox,
      customerKey,
      keyStore: session?.store,
      memberSigner,
      runTask,
      api,
    }),
    [config, publicClient, address, session, view, publicUsdc, native, backend, memberName, task, wallet, error, unlock, refresh, faucet, addToTreasury, quote, withdraw, payPrivately, claimMemberName, checkInbox, customerKey, memberSigner, runTask, api],
  );

  return <MistContext.Provider value={value}>{children}</MistContext.Provider>;
}

export function useMist(): MistState {
  const state = useContext(MistContext);
  if (!state) throw new Error('useMist must be used inside <MistProvider>');
  return state;
}
