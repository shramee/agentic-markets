// End-to-end run of the MIST flows this app uses, against the deployment in
// .env.local (scripts/hedera.sh up) and the running app (APP_URL, default
// http://localhost:3000), whose relayer submits every spend through the
// RelayRouter: join, deposit, funding a fresh agent with gas, a private
// payment, and the recipient spending it. The reserve admin key pays the test
// accounts' starting gas.
//
//   npm run e2e
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, defineChain, encodeFunctionData, erc20Abi, http, parseAbi, parseEther, toHex, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { CORE_ABI, MistClient, ownerOf, rand, type AddressBook, type ChainAdapter, type Note, type SentTx } from '@mistcash/sdk';
import { loadProver } from '@mistcash/sdk/prover';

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
  const hash = await wallet.sendTransaction(tx);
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

interface Quote {
  router: Hex;
  payload: string;
  order: { recipient: Hex; relayer: Hex; fee: string; gas: string; maxIn: string };
  feeNative: string;
  gasNative: string;
}
const quote = (recipient: Hex | null, gas = '0') => post<Quote>('/api/relay/quote', { recipient, gas });

function chainFor(account: PrivateKeyAccount): ChainAdapter {
  return {
    readContract: (address, functionName, args) => pub.readContract({ address, abi, functionName: functionName as never, args: args as never }),
    // Spends go to the app's relayer; joins and deposits are the account's own.
    sendTransaction: async (tx) => {
      if (tx.data.startsWith(HANDLE_ZKP)) {
        const sent = await post<SentTx>('/api/relay', tx);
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
function clientFor(account: PrivateKeyAccount, secret: string) {
  return new MistClient({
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

// ── payer ────────────────────────────────────────────────────────────────
const user = privateKeyToAccount(generatePrivateKey());
console.log(`payer ${user.address}`);
await send(funder, { to: user.address, data: '0x', value: parseEther('12') });
await send(user, { to: book.token, data: encodeFunctionData({ abi: parseAbi(['function faucet(address,uint256)']), functionName: 'faucet', args: [user.address, usdc(100)] }) });
const payer = clientFor(user, rand());

console.log('join (self-submitted)');
await join(payer);
assert(await payer.isMember(book.reserve, ME), 'payer is a member');

console.log('deposit 50');
await payer.deposit({ reserve: book.reserve, id: ME, amount: usdc(50), blinding: rand() });
assert(payer.total(payer.unspent(book.reserve, ME)) === usdc(50), 'shielded balance 50');

console.log('fund a fresh agent EOA with 10 USDC and 1 native of gas');
const agent = privateKeyToAccount(generatePrivateKey());
const q1 = await quote(agent.address, '1');
console.log(`   relayer fee ${q1.feeNative}, agent gas ${q1.gasNative}, up to ${fmt(BigInt(q1.order.maxIn))} USDC`);
const relayerBefore = await pub.getBalance({ address: relayer.address });
const w = await payer.spend({ id: ME, reserve: book.reserve, amount: 0n, withdraw: usdc(10) + BigInt(q1.order.maxIn), withdrawTo: q1.router, txPayload: BigInt(q1.payload) });
const agentUsdc = await balance(agent.address);
assert(agentUsdc >= usdc(10), `agent holds ${fmt(agentUsdc)} USDC (${w.secs.toFixed(1)}s proof)`);
assert((await pub.getBalance({ address: agent.address })) === parseEther('1'), 'agent holds 1 native of gas');
const tx = await pub.getTransaction({ hash: w.receipt.transactionHash });
assert(tx.from.toLowerCase() === relayer.address.toLowerCase() && tx.to?.toLowerCase() === q1.router.toLowerCase(), 'the relayer submitted the spend to the router');
const receipt = await pub.getTransactionReceipt({ hash: w.receipt.transactionHash });
const relayerAfter = await pub.getBalance({ address: relayer.address });
console.log(`   gas used ${receipt.gasUsed}; relayer balance ${relayerAfter >= relayerBefore ? '+' : '-'}${Number(relayerAfter > relayerBefore ? relayerAfter - relayerBefore : relayerBefore - relayerAfter) / 1e18}`);
assert(relayerAfter >= relayerBefore, 'the relayer earned at least its gas back');

console.log('agent sends 1 USDC with its own gas');
await send(agent, { to: book.token, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [funder.address, usdc(1)] }) });
assert((await balance(agent.address)) === agentUsdc - usdc(1), 'agent transfer landed');

console.log('private pay 5 to another MIST owner (fee-only relay)');
const recipientKey = generatePrivateKey();
const recipientSecret = rand();
const recipientOwner = await ownerOf(ME, { secret: recipientSecret, hash2: prover.hash2 });
const blinding = rand();
const q2 = await quote(null);
const before = payer.total(payer.unspent(book.reserve, ME));
await payer.spend({ id: ME, reserve: book.reserve, amount: usdc(5), to: toHex(BigInt(recipientOwner)), blindingA: blinding, withdraw: BigInt(q2.order.maxIn), withdrawTo: q2.router, txPayload: BigInt(q2.payload) });
const received = payer.notes.find((n) => n.kind === 'received' && n.blinding === blinding) as Note;
assert(!!received && received.amount === usdc(5), 'payment note appended');
assert(payer.total(payer.unspent(book.reserve, ME)) === before - usdc(5) - BigInt(q2.order.maxIn), 'payer paid 5 plus the relay fee');

console.log('recipient joins (its own gas) and withdraws the payment through the router');
const recipientAccount = privateKeyToAccount(recipientKey);
await send(funder, { to: recipientAccount.address, data: '0x', value: parseEther('1.5') });
const recipient = clientFor(recipientAccount, recipientSecret);
await join(recipient);
recipient.notes.push({ ...received, id: ME, kind: 'deposit' });
const out = privateKeyToAccount(generatePrivateKey()).address;
const q3 = await quote(out);
await recipient.spend({ id: ME, reserve: book.reserve, amount: 0n, withdraw: usdc(5), withdrawTo: q3.router, txPayload: BigInt(q3.payload) });
const got = await balance(out);
assert(got > 0n && got >= usdc(5) - BigInt(q3.order.maxIn), `recipient got ${fmt(got)} of 5 USDC after the relay fee`);

console.log('a spend binding no quote is refused');
const input = Array.from({ length: 14 }, (_, i) => (i === 10 ? 12345n : 0n));
const stray = encodeFunctionData({ abi, functionName: 'handleZkp', args: [[0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n], input as never, []] });
const res = await fetch(`${APP}/api/relay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: book.chamber, data: stray }) });
assert(res.status === 400 && /no quote/.test((await res.json()).error), 'the relayer refuses a spend binding no quote of its own');

console.log('\nall MIST flows pass');
process.exit(0);
