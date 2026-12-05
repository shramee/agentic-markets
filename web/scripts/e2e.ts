// Smoke test of the MIST flows this app uses, against the dev chain
// (scripts/dev.sh up): join, deposit, a relayed withdraw to a fresh EOA, and a
// private payment to another MIST owner that the recipient then spends.
//
//   npm run e2e
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, erc20Abi, http, keccak256, parseAbi, toHex, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { anvil } from 'viem/chains';
import { CORE_ABI, MistClient, decapsulate, deriveUkx, managerKeys, ownerOf, rand, type AddressBook, type ChainAdapter, type Note } from '@mistcash/sdk';
import { loadProver } from '@mistcash/sdk/prover';

const env = Object.fromEntries(
  readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
    .split('\n')
    .filter((l) => l.includes('=') && !l.startsWith('#'))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const abi = parseAbi(CORE_ABI);
const pub = createPublicClient({ chain: anvil, transport: http(env.HEDERA_RPC_URL) });
const book: AddressBook = {
  chamber: env.MIST_CHAMBER_ADDRESS as Hex,
  registrar: env.MIST_REGISTRAR_ADDRESS as Hex,
  reserve: env.MIST_RESERVE_ADDRESS as Hex,
  token: env.USDC_ADDRESS as Hex,
  verifier: env.MIST_VERIFIER_ADDRESS as Hex,
};
const admin = privateKeyToAccount(env.RESERVE_ADMIN_KEY as Hex);
const relayer = privateKeyToAccount(env.GAS_RELAYER_KEY as Hex);
const manager = managerKeys(env.RESERVE_ADMIN_KEY as Hex);
const prover = await loadProver();

async function send(account: PrivateKeyAccount, tx: { to: Hex; data: Hex; value?: bigint }) {
  const wallet = createWalletClient({ chain: anvil, transport: http(env.HEDERA_RPC_URL), account });
  const hash = await wallet.sendTransaction(tx);
  const r = await pub.waitForTransactionReceipt({ hash });
  return { hash, receipt: { transactionHash: hash, gasUsed: r.gasUsed, status: r.status, logs: r.logs } };
}

const HANDLE_ZKP = '0x' + keccak256(toHex('handleZkp(uint256[8],uint256[14],uint256[])')).slice(2, 10);

function chainFor(account: PrivateKeyAccount): ChainAdapter {
  return {
    readContract: (address, functionName, args) =>
      pub.readContract({ address, abi, functionName: functionName as never, args: args as never }),
    // Spends go through the relayer so the spender's address never signs them.
    sendTransaction: (tx) => send(tx.data.startsWith(HANDLE_ZKP) ? relayer : account, tx),
    getEvents: (address, eventName, fromBlock = 0n) =>
      pub.getLogs({ address, event: abi.find((i) => i.type === 'event' && i.name === eventName) as never, fromBlock, toBlock: 'latest' }) as never,
  };
}

const ME = 'me (MIST)';
function clientFor(account: PrivateKeyAccount, secret: string) {
  return new MistClient({
    book,
    chainId: anvil.id,
    chain: chainFor(account),
    prover,
    secretOf: () => secret,
    // A `0x` name is a note owner: an address, or a MIST owner field as hex.
    addressOf: (name) => (name.startsWith('0x') ? (name as Hex) : account.address),
    callbacks: { onProgress: (s) => console.log('   ·', s) },
  });
}

async function join(client: MistClient) {
  await client.join({
    id: ME,
    reserve: book.reserve,
    managerPublicKey: manager.publicKey,
    managerSide: async ({ cipherText, reserve, mistAddr }) => {
      const ukx = deriveUkx(decapsulate(cipherText, manager.secretKey), reserve, mistAddr);
      const leaf = BigInt(await prover.hash2(mistAddr, ukx));
      const now = BigInt(Math.floor(Date.now() / 1000));
      const chainTime = (await pub.getBlock()).timestamp;
      const deadline = (chainTime > now ? chainTime : now) + 3600n;
      const digest = await pub.readContract({ address: book.registrar, abi, functionName: 'registerUserDigest', args: [reserve, leaf, admin.address, deadline] });
      return { ukx, signer: admin.address, deadline, signature: await admin.sign({ hash: digest }) };
    },
  });
}

const usdc = (n: number) => BigInt(Math.round(n * 1e6));
const balance = (a: Hex) => pub.readContract({ address: book.token, abi: erc20Abi, functionName: 'balanceOf', args: [a] });
const assert = (ok: boolean, msg: string) => {
  if (!ok) throw new Error(`FAIL: ${msg}`);
  console.log(`ok  ${msg}`);
};

// ── payer ────────────────────────────────────────────────────────────────
const user = privateKeyToAccount(generatePrivateKey());
await send(relayer, { to: user.address, data: '0x', value: 10n ** 18n });
await send(user, { to: book.token, data: (await import('viem')).encodeFunctionData({ abi: parseAbi(['function faucet(address,uint256)']), functionName: 'faucet', args: [user.address, usdc(100)] }) });
const payer = clientFor(user, rand());

console.log('join');
await join(payer);
assert(await payer.isMember(book.reserve, ME), 'payer is a member');

console.log('deposit 50');
await payer.deposit({ reserve: book.reserve, id: ME, amount: usdc(50), blinding: rand() });
assert(payer.total(payer.unspent(book.reserve, ME)) === usdc(50), 'shielded balance 50');

console.log('withdraw 10 to a fresh agent EOA');
const agent = privateKeyToAccount(generatePrivateKey());
const w = await payer.spend({ id: ME, reserve: book.reserve, amount: 0n, withdraw: usdc(10), withdrawTo: agent.address });
assert((await balance(agent.address)) === usdc(10), `agent EOA holds 10 USDC (${w.secs.toFixed(1)}s proof)`);
const tx = await pub.getTransaction({ hash: w.receipt.transactionHash });
assert(tx.from.toLowerCase() === relayer.address.toLowerCase(), 'the relayer, not the payer, submitted the spend');

console.log('private pay 5 to another MIST owner');
const recipientKey = generatePrivateKey();
const recipientSecret = rand();
const recipientOwner = await ownerOf(ME, { secret: recipientSecret, hash2: prover.hash2 });
const blinding = rand();
const paid = await payer.spend({ id: ME, reserve: book.reserve, amount: usdc(5), to: toHex(BigInt(recipientOwner)), blindingA: blinding });
const received = payer.notes.find((n) => n.kind === 'received' && n.blinding === blinding) as Note;
assert(!!received && received.amount === usdc(5), 'payment note appended');
assert(payer.total(payer.unspent(book.reserve, ME)) === usdc(35), 'payer shielded balance 35');
void paid;

console.log('recipient joins and withdraws the payment');
const recipientAccount = privateKeyToAccount(recipientKey);
await send(relayer, { to: recipientAccount.address, data: '0x', value: 10n ** 17n });
const recipient = clientFor(recipientAccount, recipientSecret);
await join(recipient);
recipient.notes.push({ ...received, id: ME, kind: 'deposit' });
const out = privateKeyToAccount(generatePrivateKey()).address;
await recipient.spend({ id: ME, reserve: book.reserve, amount: 0n, withdraw: usdc(5), withdrawTo: out });
assert((await balance(out)) === usdc(5), 'recipient withdrew 5 USDC');
console.log('\nall MIST flows pass');
process.exit(0);
