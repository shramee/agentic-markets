#!/usr/bin/env node
// The marketplace Committee on Hedera testnet: a native account whose key is a
// threshold key list (a platform multisig).
//
//   node committee.mjs create <keysFile> <threshold> <members> <hbar>
//       Generates the member keys into <keysFile> (mode 600, once) and creates the
//       account. Prints {"account":"0.0.N","evm":"0x..."}.
//   node committee.mjs execute <keysFile> <account> <contract> <calldata> [signers]
//       Calls <contract> (an EVM address) from the account, signed by the first
//       [signers] member keys (default: all). Prints {"transactionId","hash"}.
//
// HEDERA_DEPLOYER_KEY (ECDSA hex) and HEDERA_DEPLOYER_ACCOUNT pay for `create`.
// The account pays for `execute`. Keys never reach stdout.
import { closeSync, existsSync, openSync, readFileSync, writeSync } from "node:fs";
import {
  AccountCreateTransaction,
  Client,
  ContractExecuteTransaction,
  Hbar,
  KeyList,
  PrivateKey,
} from "@hiero-ledger/sdk";

const MIRROR = "https://testnet.mirrornode.hedera.com/api/v1";
const [cmd, keysFile, ...args] = process.argv.slice(2);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readKeys = () => JSON.parse(readFileSync(keysFile, "utf8"));
const memberKeys = (members) => members.map((k) => PrivateKey.fromStringED25519(k));

async function mirror(path) {
  for (let i = 0; i < 10; i++) {
    const res = await fetch(`${MIRROR}${path}`);
    if (res.ok) return res.json();
    await sleep(2000);
  }
  throw new Error(`mirror node: ${path} not found`);
}

// The msg.sender a contract sees from a native account without an EVM alias.
const longZero = (num) => `0x${"0".repeat(24)}${BigInt(num).toString(16).padStart(16, "0")}`;

async function create(threshold, count, hbar) {
  // Member keys are generated once; an earlier run that stopped before the account existed reuses them.
  if (!existsSync(keysFile)) {
    const fresh = Array.from({ length: Number(count) }, () => PrivateKey.generateED25519());
    const fd = openSync(keysFile, "w", 0o600);
    writeSync(fd, JSON.stringify({ threshold: Number(threshold), members: fresh.map((k) => k.toStringRaw()) }, null, 2));
    closeSync(fd);
  }
  const { threshold: stored, members } = readKeys();
  const keys = memberKeys(members);
  threshold = stored;

  const client = Client.forTestnet().setOperator(
    process.env.HEDERA_DEPLOYER_ACCOUNT,
    PrivateKey.fromStringECDSA(process.env.HEDERA_DEPLOYER_KEY),
  );
  const tx = await new AccountCreateTransaction()
    .setKeyWithoutAlias(new KeyList(keys.map((k) => k.publicKey), Number(threshold)))
    .setInitialBalance(new Hbar(Number(hbar)))
    .setAccountMemo("MIST market Committee")
    .execute(client);
  const account = (await tx.getReceipt(client)).accountId;
  console.log(JSON.stringify({ account: account.toString(), evm: longZero(account.num) }));
  client.close();
}

async function execute(account, contract, calldata, signers) {
  const { threshold, members } = readKeys();
  const keys = memberKeys(members);
  const count = signers === undefined ? keys.length : Number(signers);
  const { contract_id: contractId } = await mirror(`/contracts/${contract}`);

  // The first member key is the operator's own signature; the rest are added
  // before the transaction goes out, so exactly `count` keys sign it.
  const client = Client.forTestnet().setOperator(account, keys[0]);
  const tx = await new ContractExecuteTransaction()
    .setContractId(contractId)
    .setGas(1_000_000)
    .setFunctionParameters(Buffer.from(calldata.replace(/^0x/, ""), "hex"))
    .freezeWith(client);
  for (const key of keys.slice(1, count)) await tx.sign(key);

  const response = await tx.execute(client);
  // The receipt is a free query; a record query would need a payment the one operator key cannot sign alone.
  const receipt = await response.getReceipt(client);
  // 0.0.N@secs.nanos -> 0.0.N-secs-nanos
  const [payer, stamp] = response.transactionId.toString().split("@");
  const id = `${payer}-${stamp.replace(".", "-")}`;
  const result = await mirror(`/contracts/results/${id}`);
  console.log(JSON.stringify({
    transactionId: response.transactionId.toString(),
    hash: result.hash,
    status: receipt.status.toString(),
    threshold,
    signers: count,
  }));
  client.close();
}

try {
  if (cmd === "create") await create(...args);
  else if (cmd === "execute") await execute(...args);
  else throw new Error("usage: committee.mjs create|execute <keysFile> ...");
} catch (e) {
  console.error(`error: ${e.status ?? ""} ${e.message}`.trim());
  process.exit(1);
}
process.exit(0);
