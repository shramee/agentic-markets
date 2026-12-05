'use client';

// One MistClient per connected account, shared through React context, plus
// every console action with its progress stages.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { bytesToHex, createPublicClient, erc20Abi, http, type Hex, type PublicClient } from 'viem';
import { useAccount, useConfig } from 'wagmi';
import { signMessage } from 'wagmi/actions';
import { MistClient, ownerOf, type StorageAdapter } from '@mistcash/sdk';
import { chainOf, type PublicConfig } from '@/lib/shared/config';
import { inboxKeys, open, type Envelope, type MistReceive } from '@/lib/shared/receive';
import { acceptOpening } from '@/lib/shared/wallet';
import { browserChain, type WalletStatus } from './chain';
import { consoleKey, mistSecret } from './identity';
import { getProver } from './prover';
import { loadWallet, localStore, saveWallet } from './storage';
import { ME, MistTreasuryService } from './treasury';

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
  receiveName: string | null;
  task: Task | null;
  /** What the wallet is doing inside the running task. */
  wallet: WalletStatus;
  error: string | null;
  setError: (e: string | null) => void;
  unlock: () => Promise<void>;
  refresh: () => Promise<void>;
  faucet: () => Promise<void>;
  addToTreasury: (amount: bigint) => Promise<boolean>;
  fundAgent: (address: Hex, amount: bigint) => Promise<Hex | null>;
  /** Withdraw from the treasury to any address. */
  withdraw: (to: Hex, amount: bigint) => Promise<Hex | null>;
  treasury?: MistTreasuryService;
  payPrivately: (name: string, receive: MistReceive, amount: bigint) => Promise<Hex | null>;
  claimReceiveName: (label: string) => Promise<boolean>;
  checkInbox: () => Promise<number>;
  /** Run `fn` as a task with these stages; `step(label)` moves to a stage. */
  runTask: <T>(label: string, stages: string[], fn: (step: (s: string) => void) => Promise<T>) => Promise<T | null>;
  api: <T>(path: string, init?: RequestInit) => Promise<T>;
}

const MistContext = createContext<MistState | null>(null);

export const JOIN = ['Exchanging keys', 'Registering'];
export const SPEND = ['Proving in your browser', 'Relayer submitting'];

export function MistProvider({ config, children }: { config: PublicConfig; children: ReactNode }) {
  const wagmi = useConfig();
  const { address, isConnected } = useAccount();
  const publicClient = useMemo(
    () => createPublicClient({ chain: chainOf(config), transport: http(config.rpcUrl), pollingInterval: 1_000 }) as PublicClient,
    [config],
  );
  const [wallet, setWallet] = useState<WalletStatus>(null);
  const [session, setSession] = useState<Session>();
  const [task, setTask] = useState<Task | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [backend, setBackend] = useState<string | null>(null);
  const [view, setView] = useState({ isMember: false, shielded: 0n, publicUsdc: 0n, native: 0n });
  const [receiveName, setReceiveName] = useState<string | null>(null);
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
      setReceiveName(null);
    }
  }, [address, isConnected, session]);

  const refresh = useCallback(
    async (s: Session | undefined = session) => {
      const who = s?.address ?? address;
      if (!who) return;
      const [publicUsdc, native, isMember] = await Promise.all([
        publicClient.readContract({ address: config.book.token, abi: erc20Abi, functionName: 'balanceOf', args: [who] }),
        publicClient.getBalance({ address: who }),
        s ? s.treasury.isMember() : Promise.resolve(false),
      ]);
      setView({ isMember, publicUsdc, native, shielded: s ? s.treasury.getShieldedBalance() : 0n });
    },
    [session, address, publicClient, config.book.token],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Wallet balances come from the chain: re-read them on every new block.
  const who = session?.address ?? address;
  useEffect(() => {
    if (!who) return;
    const read = async () => {
      const [publicUsdc, native] = await Promise.all([
        publicClient.readContract({ address: config.book.token, abi: erc20Abi, functionName: 'balanceOf', args: [who] }),
        publicClient.getBalance({ address: who }),
      ]);
      setView((v) => (v.publicUsdc === publicUsdc && v.native === native ? v : { ...v, publicUsdc, native }));
    };
    return publicClient.watchBlockNumber({ onBlockNumber: () => void read().catch(() => {}), emitOnBegin: true, poll: true });
  }, [who, publicClient, config.book.token]);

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
      const s: Session = { address, client, store, secret, consoleKey: consoleKey(secret), treasury: new MistTreasuryService(client, config.book.reserve) };
      setReceiveName((await store.get('receiveName')) ?? null);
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

  const faucet = useCallback(async () => {
    if (!address) return;
    await runTask('Requesting test USDC', [`Minting 100 ${config.token.symbol}`], async () => {
      const res = await fetch('/api/faucet', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address }) });
      if (!res.ok) throw new Error((await res.json()).error);
    });
  }, [address, runTask, config.token.symbol]);

  const addToTreasury = useCallback(
    async (amount: bigint) =>
      (await runTask('Adding to treasury', [...JOIN, 'Approving', 'Depositing'], async () => {
        if (!session) throw new Error('Unlock your MIST identity first.');
        await session.treasury.addToTreasury(amount);
        return true;
      })) ?? false,
    [session, runTask],
  );

  const fundAgent = useCallback(
    async (agent: Hex, amount: bigint) =>
      runTask('Funding agent', [...JOIN, ...SPEND], async () => {
        if (!session) throw new Error('Unlock your MIST identity first.');
        return session.treasury.fundAgentWallet(agent, amount);
      }),
    [session, runTask],
  );

  const withdraw = useCallback(
    async (to: Hex, amount: bigint) =>
      runTask('Withdrawing from treasury', [...JOIN, ...SPEND], async () => {
        if (!session) throw new Error('Unlock your MIST identity first.');
        return session.treasury.withdraw(to, amount);
      }),
    [session, runTask],
  );

  const payPrivately = useCallback(
    async (name: string, receive: MistReceive, amount: bigint) =>
      runTask(`Paying ${name} privately`, [...JOIN, ...SPEND, 'Sealing to their inbox'], async (step) => {
        if (!session) throw new Error('Unlock your MIST identity first.');
        const { txHash, envelope } = await session.treasury.payPrivately(receive, amount);
        step('Sealing to their inbox');
        await api('/api/ens/inbox', { method: 'POST', body: JSON.stringify({ name, envelope }) });
        return txHash;
      }),
    [session, runTask, api],
  );

  const claimReceiveName = useCallback(
    async (label: string) =>
      (await runTask('Claiming your receive name', ['Deriving your inbox key', 'Writing ENS records'], async (step) => {
        if (!session) throw new Error('Unlock your MIST identity first.');
        const owner = await ownerOf(ME, { secret: session.secret, hash2: session.client.prover.hash2 });
        const inbox = bytesToHex(inboxKeys(session.secret).publicKey);
        step('Writing ENS records');
        const { name } = await api<{ name: string }>('/api/ens/claim', { method: 'POST', body: JSON.stringify({ label, owner, inbox }) });
        await session.store.set('receiveName', name);
        setReceiveName(name);
        return true;
      })) ?? false,
    [session, runTask, api],
  );

  const checkInbox = useCallback(async () => {
    if (!session || !receiveName) return 0;
    const { envelopes } = await api<{ envelopes: { id: number; envelope: Envelope }[] }>(`/api/ens/inbox/${encodeURIComponent(receiveName)}`);
    const { secretKey } = inboxKeys(session.secret);
    let added = 0;
    for (const { envelope } of envelopes) {
      const opening = await open(secretKey, envelope);
      if (opening && (await acceptOpening(session.client, publicClient, ME, opening, BigInt(config.startBlock)))) added++;
    }
    if (added) await saveWallet(session.client, session.store);
    await refresh();
    return added;
  }, [session, receiveName, api, publicClient, config.startBlock, refresh]);

  const value = useMemo<MistState>(
    () => ({
      config,
      publicClient,
      address,
      unlocked: !!session,
      consoleKey: session?.consoleKey,
      treasury: session?.treasury,
      ...view,
      backend,
      receiveName,
      task,
      wallet,
      error,
      setError,
      unlock,
      refresh: () => refresh(),
      faucet,
      addToTreasury,
      fundAgent,
      withdraw,
      payPrivately,
      claimReceiveName,
      checkInbox,
      runTask,
      api,
    }),
    [config, publicClient, address, session, view, backend, receiveName, task, wallet, error, unlock, refresh, faucet, addToTreasury, fundAgent, withdraw, payPrivately, claimReceiveName, checkInbox, runTask, api],
  );

  return <MistContext.Provider value={value}>{children}</MistContext.Provider>;
}

export function useMist(): MistState {
  const state = useContext(MistContext);
  if (!state) throw new Error('useMist must be used inside <MistProvider>');
  return state;
}
