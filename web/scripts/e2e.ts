// End-to-end run of the MIST flows this app uses, against the deployment in
// .env.local (scripts/hedera.sh up) and the running app (APP_URL, default
// http://localhost:3000), whose relayer submits withdrawals through the
// RelayRouter (docs/relay-middleware.md): join, deposit, funding a fresh agent
// with gas, a private payment paid for by a fee withdrawal, and the recipient
// withdrawing it. The reserve admin key pays the test accounts' starting gas.
// The recipient is the marketplace's Provider, who withdraws to their Member
// key with gas; where the marketplace is deployed, scripts/e2e-market.ts then
// runs the Job lifecycle between that Provider and the payer's Treasury. The
// Provider is the same MIST identity on every run, so its join, Member name
// and Service carry over: .dev/e2e-provider.json (mode 600) keeps its secret
// and wallet state.
//
// Every relay is quoted first, and a relayer fee above E2E_MAX_RELAY_FEE
// (USDC, default 25) stops the run before anything is proved.
//
//   npm run e2e
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, defineChain, encodeFunctionData, erc20Abi, http, parseAbi, parseEther, toHex, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { CORE_ABI, MistClient, ownerOf, rand, type AddressBook, type ChainAdapter, type Note, type SentTx, type StorageAdapter } from '@mistcash/sdk';
import { loadProver } from '@mistcash/sdk/prover';
import { memberKey } from '@/lib/client/identity';
import { sendAfterPrevious } from '@/lib/client/chain';
import { loadWallet, saveWallet } from '@/lib/client/storage';
import { MistTreasuryService } from '@/lib/client/treasury';
import type { RelayQuote } from '@/lib/shared/relay';
import { PRICE, runMarket, settled, type MarketRun } from './e2e-market';

const env = Object.fromEntries(
  readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
    .split('\n')
    .filter((l) => l.includes('=') && !l.startsWith('#'))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const APP = process.env.APP_URL ?? 'http://localhost:3000';
const chainId = Number(env.MIST_CHAIN_ID);
const chain = defineChain({ id: chainId, name: `chain ${chainId}`, nativeCurrency: { name: 'native', symbol: 'N', decimals: 18 }, rpcUrls: { default: { http: [env.HEDERA_RPC_URL] } } });
const abi = parseAbi(CORE_ABI);
const pub = createPublicClient({ chain, transport: http(env.HEDERA_RPC_URL), pollingInterval: 1_000 });
const book: AddressBook = {
  chamber: env.MIST_CHAMBER_ADDRESS as Hex,
  registrar: env.MIST_REGISTRAR_ADDRESS as Hex,
  reserve: env.MIST_RESERVE_ADDRESS as Hex,
  token: env.USDC_ADDRESS as Hex,
  verifier: env.MIST_VERIFIER_ADDRESS as Hex,
};
const startBlock = BigInt(env.MIST_START_BLOCK ?? '0');
const funder = privateKeyToAccount(env.RESERVE_ADMIN_KEY as Hex);
const relayer = privateKeyToAccount(env.GAS_RELAYER_KEY as Hex);
const prover = await loadProver();

async function send(account: PrivateKeyAccount, tx: { to: Hex; data: Hex; value?: bigint }): Promise<SentTx> {
  const wallet = createWalletClient({ chain, transport: http(env.HEDERA_RPC_URL), account });
  const hash = await sendAfterPrevious(() => wallet.sendTransaction(tx));
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (r.status !== 'success') throw new Error(`reverted: ${hash}`);
  return { hash, receipt: { transactionHash: hash, gasUsed: r.gasUsed, status: r.status, logs: r.logs } };
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${APP}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json();
  if (!res.ok) throw new Error(`${path}: ${json.error}`);
  return json as T;
}

type Quote = RelayQuote;
const maxRelayFee = BigInt(Math.round(Number(process.env.E2E_MAX_RELAY_FEE ?? 25) * 1e6));
/** The relay terms, refused when the relayer's fee costs more than E2E_MAX_RELAY_FEE at the pool's price. */
async function checkedQuote(params: object): Promise<Quote> {
  const q = await post<Quote>('/api/relay/quote', params);
  if (BigInt(q.feeIn) > maxRelayFee) {
    throw new Error(`FAIL: the relayer's ${q.feeNative} native fee costs ${fmt(BigInt(q.feeIn))} USDC at the pool's price, above E2E_MAX_RELAY_FEE: the pool's HBAR price is too high, and selling HBAR into the pool brings it back down`);
  }
  return q;
}
const quote = (recipient: Hex, gas = '0') => checkedQuote({ recipient, gas });
let credit: string | undefined;

function chainFor(account: PrivateKeyAccount): ChainAdapter {
  return {
    readContract: (address, functionName, args) => pub.readContract({ address, abi, functionName: functionName as never, args: args as never }),
    // Spends go to the app's relayer; joins and deposits are the account's own.
    sendTransaction: async (tx) => {
      if (tx.data.startsWith(HANDLE_ZKP)) {
        const sent = await post<SentTx>('/api/relay', { ...tx, credit });
        credit = undefined;
        return { ...sent, receipt: { ...sent.receipt, gasUsed: BigInt(sent.receipt.gasUsed ?? 0) } };
      }
      return send(account, tx);
    },
    getEvents: (address, eventName, fromBlock = 0n) =>
      pub.getLogs({
        address,
        event: abi.find((i) => i.type === 'event' && i.name === eventName) as never,
        fromBlock: fromBlock > startBlock ? fromBlock : startBlock,
        toBlock: 'latest',
      }) as never,
  };
}
const HANDLE_ZKP = encodeFunctionData({ abi, functionName: 'handleZkp', args: [[0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n], [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n], []] }).slice(0, 10);

const ME = 'me (MIST)';
function clientFor(account: PrivateKeyAccount, secret: string, store?: StorageAdapter) {
  return new MistClient({
    store,
    book,
    chainId,
    chain: chainFor(account),
    prover,
    secretOf: () => secret,
    // A `0x` name is a note owner: an address, or a MIST owner field as hex.
    addressOf: (name) => (name.startsWith('0x') ? (name as Hex) : account.address),
    callbacks: { onProgress: (s) => console.log('   ·', s) },
  });
}

const manager = await (await fetch(`${APP}/api/reserve/manager-key`)).json();
async function join(client: MistClient) {
  const { hexToBytes, bytesToHex } = await import('viem');
  await client.join({
    id: ME,
    reserve: book.reserve,
    managerPublicKey: hexToBytes(manager.publicKey),
    managerSide: async (req) => {
      const a = await post<{ ukx: string; signer: Hex; deadline: string; signature: Hex }>('/api/reserve/join', { ...req, cipherText: bytesToHex(req.cipherText) });
      return { ...a, deadline: BigInt(a.deadline) };
    },
  });
}

const usdc = (n: number) => BigInt(Math.round(n * 1e6));
const fmt = (u: bigint) => (Number(u) / 1e6).toFixed(6);
const balance = (a: Hex) => pub.readContract({ address: book.token, abi: erc20Abi, functionName: 'balanceOf', args: [a] });
const assert = (ok: boolean, msg: string) => {
  if (!ok) throw new Error(`FAIL: ${msg}`);
  console.log(`ok  ${msg}`);
};

// Nothing is spent while the relay pool prices the relayer's fee too high.
const preflight = await quote(funder.address);
console.log(`relayer fee ${preflight.feeNative} native, ${fmt(BigInt(preflight.feeIn))} USDC at the pool's price`);

// ── payer ────────────────────────────────────────────────────────────────
const user = privateKeyToAccount(generatePrivateKey());
console.log(`payer ${user.address}`);
await send(funder, { to: user.address, data: '0x', value: parseEther('7') });
await send(user, { to: book.token, data: encodeFunctionData({ abi: parseAbi(['function faucet(address,uint256)']), functionName: 'faucet', args: [user.address, usdc(1000)] }) });
const payerSecret = rand();
const payer = clientFor(user, payerSecret);

console.log('join (self-submitted)');
await join(payer);
assert(await payer.isMember(book.reserve, ME), 'payer is a member');

// Plenty of test USDC, so the relay fees fit at any pool price.
console.log('deposit 300');
await payer.deposit({ reserve: book.reserve, id: ME, amount: usdc(300), blinding: rand() });
assert(payer.total(payer.unspent(book.reserve, ME)) === usdc(300), 'shielded balance 300');

console.log('fund a fresh agent EOA with 10 USDC and 1 native of gas');
const agent = privateKeyToAccount(generatePrivateKey());
const q1 = await quote(agent.address, '1');
const swap1 = BigInt(q1.terms.swapToFeeAmount);
console.log(`   relayer fee ${q1.feeNative}, agent gas ~${q1.gasNative}, swapping ${fmt(swap1)} USDC`);
const relayerBefore = await pub.getBalance({ address: relayer.address });
const w = await payer.spend({ id: ME, reserve: book.reserve, amount: 0n, withdraw: usdc(10) + swap1, withdrawTo: q1.router, txPayload: BigInt(q1.payload) });
const agentUsdc = await settled(() => balance(agent.address), (b) => b === usdc(10));
assert(agentUsdc === usdc(10), `agent holds exactly 10 USDC (${w.secs.toFixed(1)}s proof)`);
const agentGas = await settled(() => pub.getBalance({ address: agent.address }), (g) => g >= parseEther('1'));
assert(agentGas >= parseEther('1'), `agent holds ${Number(agentGas) / 1e18} native of gas (at least the 1 asked for)`);
const tx = await pub.getTransaction({ hash: w.receipt.transactionHash });
assert(tx.from.toLowerCase() === relayer.address.toLowerCase() && tx.to?.toLowerCase() === q1.router.toLowerCase(), 'the relayer submitted the spend to the router');
const receipt = await pub.getTransactionReceipt({ hash: w.receipt.transactionHash });
const relayerAfter = await settled(() => pub.getBalance({ address: relayer.address }), (a) => a >= relayerBefore);
console.log(`   gas used ${receipt.gasUsed}; relayer balance ${relayerAfter >= relayerBefore ? '+' : '-'}${Number(relayerAfter > relayerBefore ? relayerAfter - relayerBefore : relayerBefore - relayerAfter) / 1e18}`);
assert(relayerAfter >= relayerBefore, 'the relayer earned at least its gas back');

console.log('agent sends 1 USDC with its own gas');
await send(agent, { to: book.token, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [funder.address, usdc(1)] }) });
assert((await settled(() => balance(agent.address), (b) => b === agentUsdc - usdc(1))) === agentUsdc - usdc(1), 'agent transfer landed');

console.log('private pay 40 to another MIST owner, paid by a fee withdrawal');
const providerFile = new URL('../../.dev/e2e-provider.json', import.meta.url);
const providerState: { secret: string; store: Record<string, string> } = existsSync(providerFile)
  ? JSON.parse(readFileSync(providerFile, 'utf8'))
  : { secret: rand(), store: {} };
const saveProvider = () => writeFileSync(providerFile, JSON.stringify(providerState, null, 2), { mode: 0o600 });
saveProvider();
const providerStore: StorageAdapter = {
  get: (key) => providerState.store[key] ?? null,
  set: (key, value) => {
    providerState.store[key] = value;
    saveProvider();
  },
};
const recipientKey = generatePrivateKey();
const recipientSecret = providerState.secret;
const providerMember = privateKeyToAccount(memberKey(recipientSecret));
const recipientOwner = await ownerOf(ME, { secret: recipientSecret, hash2: prover.hash2 });
const blinding = rand();
const q2 = await checkedQuote({ privateSend: true });
const swap2 = BigInt(q2.terms.swapToFeeAmount);
const before = payer.total(payer.unspent(book.reserve, ME));
const relayerUsdc = await balance(relayer.address);
await payer.spend({ id: ME, reserve: book.reserve, amount: 0n, withdraw: swap2, withdrawTo: q2.router, txPayload: BigInt(q2.payload) });
assert((await balance(relayer.address)) === relayerUsdc, 'the fee withdrawal swapped all it withdrew');
credit = q2.payload;
await payer.spend({ id: ME, reserve: book.reserve, amount: usdc(40), to: toHex(BigInt(recipientOwner)), blindingA: blinding });
const received = payer.notes.find((n) => n.kind === 'received' && n.blinding === blinding) as Note;
assert(!!received && received.amount === usdc(40), 'payment note appended');
assert(payer.total(payer.unspent(book.reserve, ME)) === before - usdc(40) - swap2, 'payer paid 40 plus the relay fee');

const recipientAccount = privateKeyToAccount(recipientKey);
const recipient = clientFor(recipientAccount, recipientSecret, providerStore);
await loadWallet(recipient, providerStore);
if (!(await recipient.isMember(book.reserve, ME))) {
  console.log('recipient joins (its own gas)');
  await send(funder, { to: recipientAccount.address, data: '0x', value: parseEther('1.5') });
  await join(recipient);
  await saveWallet(recipient, providerStore);
}
console.log('recipient withdraws the payment to its Member key through the router, buying it 2 native of gas for its Job steps');
recipient.notes.push({ ...received, id: ME, kind: 'deposit' });
const out = providerMember.address;
const [outUsdc, outGas] = await Promise.all([balance(out), pub.getBalance({ address: out })]);
const q3 = await quote(out, '2');
await recipient.spend({ id: ME, reserve: book.reserve, amount: 0n, withdraw: usdc(40), withdrawTo: q3.router, txPayload: BigInt(q3.payload) });
await saveWallet(recipient, providerStore);
const expected = usdc(40) - BigInt(q3.terms.swapToFeeAmount);
const got = (await settled(() => balance(out), (b) => b - outUsdc === expected)) - outUsdc;
assert(got === expected, `recipient got ${fmt(got)} of 40 USDC after the relay fee`);
assert((await settled(() => pub.getBalance({ address: out }), (g) => g - outGas >= parseEther('2'))) - outGas >= parseEther('2'), 'and at least 2 native of gas');

console.log('unpaid spends are refused');
const stray = (input: bigint[]) => encodeFunctionData({ abi, functionName: 'handleZkp', args: [[0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n], input as never, []] });
const refusal = async (data: Hex, extra = {}) => {
  const res = await fetch(`${APP}/api/relay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: book.chamber, data, ...extra }) });
  return res.status === 400 ? ((await res.json()).error as string) : '';
};
const toRouter = Array.from({ length: 14 }, (_, i) => (i === 6 ? 1n : i === 9 ? BigInt(q1.router) : i === 10 ? 12345n : 0n));
assert(/binds no terms/.test(await refusal(stray(toRouter))), 'a withdrawal binding no quoted terms is refused');
assert(/private sends paid/.test(await refusal(stray(Array(14).fill(0n)), { credit: q2.payload })), 'a used credit pays for no second private send');

console.log('\nall MIST flows pass');

if (env.MARKET_ESCROW_ADDRESS && env.MARKET_REGISTRY_ADDRESS && env.ENS_PARENT_NAME) {
  const config: MarketRun['config'] = {
    chainId,
    chainName: chain.name,
    rpcUrl: env.HEDERA_RPC_URL,
    nativeSymbol: chainId === 296 ? 'HBAR' : 'ETH',
    explorerUrl: env.EXPLORER_URL || (chainId === 296 ? 'https://hashscan.io/testnet' : null),
    startBlock: String(startBlock),
    book,
    token: { decimals: 6, symbol: 'USDC' },
    ensParent: env.ENS_PARENT_NAME,
    devWallet: false,
    agentGas: env.AGENT_GAS ?? '1',
    market: { registry: env.MARKET_REGISTRY_ADDRESS as Hex, escrow: env.MARKET_ESCROW_ADDRESS as Hex, committee: null },
    customerGas: env.CUSTOMER_GAS ?? '2',
    mcp: { serverPath: '', apiUrl: APP },
  };
  assert(payer.total(payer.unspent(book.reserve, ME)) >= 3n * PRICE, 'the payer\'s Treasury holds three Jobs\' price');
  await runMarket({
    app: APP,
    pub,
    config,
    hash2: prover.hash2,
    send,
    quote,
    assert,
    customer: { treasury: new MistTreasuryService(payer, book.reserve, payerSecret), secret: payerSecret },
    provider: { secret: recipientSecret, label: `e2e-${providerMember.address.slice(2, 10).toLowerCase()}` },
  });
  console.log('\nall marketplace flows pass');
} else {
  console.log('\nthe marketplace is not deployed on this chain: its flows are skipped');
}
process.exit(0);
