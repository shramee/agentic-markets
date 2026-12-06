// MistTreasuryService: the user's private treasury. Notes, proofs and the
// MIST secret stay in this browser; the server only relays the proofs. A
// withdrawal pays its relay out of itself through the RelayRouter, which sells
// the quote's `swapToFeeAmount` on Uniswap for the relayer's fee
// (docs/relay-middleware.md). A private send pays with a fee withdrawal first.
import { bytesToHex, getAddress, hexToBytes, isAddress, type Hex } from 'viem';
import { MistClient, ownerOf, rand, type ChainAdapter, type ManagerApproval, type Note } from '@mistcash/sdk';
import { ownerName, seal, type Envelope, type MistReceive, type NoteOpening } from '@/lib/shared/receive';
import { termsOf, type RelayQuote } from '@/lib/shared/relay';
import { payNextSendWith } from './chain';

export const ME = 'me (MIST)';

/** The reserve's half of a join, from this app's reserve service. */
async function reserveHalf() {
  const { publicKey } = (await (await fetch('/api/reserve/manager-key')).json()) as { publicKey: Hex };
  return {
    managerPublicKey: hexToBytes(publicKey),
    managerSide: async (req: { cipherText: Uint8Array; reserve: Hex; mistAddr: string }): Promise<ManagerApproval> => {
      const res = await fetch('/api/reserve/join', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...req, cipherText: bytesToHex(req.cipherText) }),
      });
      if (!res.ok) throw new Error(`The reserve refused the join: ${(await res.json()).error}`);
      const a = (await res.json()) as Omit<ManagerApproval, 'deadline'> & { deadline: string };
      return { ...a, deadline: BigInt(a.deadline) };
    },
  };
}

export class MistTreasuryService {
  constructor(
    readonly client: MistClient,
    readonly reserve: Hex,
    /** The MIST secret the Treasury's note owner comes from. */
    private readonly secret: string,
  ) {}

  isMember() {
    return this.client.isMember(this.reserve, ME);
  }

  /** A reserve with members lets only members spend: join once, before the first spend. */
  async ensureMember() {
    if (await this.isMember()) return;
    await this.client.join({ id: ME, reserve: this.reserve, ...(await reserveHalf()) });
  }

  /** Shield `amount` USDC base units into a private note. */
  async addToTreasury(amount: bigint) {
    await this.ensureMember();
    return this.client.deposit({ reserve: this.reserve, id: ME, amount, blinding: rand() });
  }

  /**
   * Shield USDC held by a one-time Customer key: the key deposits a note the
   * Treasury owns, sending through `chain` and paying its own gas. The key
   * need not join the reserve to deposit, and the deposit names no Treasury on
   * chain. The note joins the Treasury's notes.
   */
  async shieldFrom(chain: ChainAdapter, amount: bigint): Promise<Note> {
    const { client } = this;
    const owner = await ownerOf(ME, { secret: this.secret, hash2: client.prover.hash2 });
    const key = new MistClient({
      book: client.book,
      chainId: client.chainId,
      chain,
      prover: client.prover,
      // A `0x` name is a note owner: the Treasury's MIST owner field as hex.
      addressOf: (name) => name as Hex,
    });
    const note = { ...(await key.deposit({ reserve: this.reserve, id: ownerName(owner), amount, blinding: rand() })), id: ME };
    client.notes.push(note);
    return note;
  }

  /** Spendable shielded balance, in USDC base units. */
  getShieldedBalance(): bigint {
    return this.client.total(this.client.unspent(this.reserve, ME));
  }

  /**
   * One ZK spend from the treasury to any address, submitted by the relayer:
   * the chain sees the Chamber paying `to`, not which deposit or whose. `to`
   * gets `amount`, plus the gas the swap buys beyond the relayer's fee.
   */
  async withdraw(to: Hex, amount: bigint, quote: RelayQuote): Promise<Hex> {
    if (!isAddress(to)) throw new Error(`Not an address: ${to}`);
    const t = termsOf(quote);
    if (t.finalRecipient.toLowerCase() !== to.toLowerCase()) throw new Error('That quote pays another address.');
    if (amount < 0n || amount + BigInt(quote.gasIn) === 0n) throw new Error('Enter an amount above zero.');
    if (amount + t.swapToFeeAmount > this.getShieldedBalance()) throw new Error('That and the relay fee are more than your shielded balance.');
    await this.ensureMember();
    const { receipt } = await this.client.spend({
      id: ME,
      reserve: this.reserve,
      amount: 0n,
      withdraw: amount + t.swapToFeeAmount,
      withdrawTo: getAddress(quote.router),
      txPayload: BigInt(quote.payload),
    });
    return receipt.transactionHash;
  }

  /** Fund an agent: a withdrawal into its EOA, with gas bought for it. */
  fundAgentWallet(agentAddress: Hex, amount: bigint, quote: RelayQuote): Promise<Hex> {
    return this.withdraw(agentAddress, amount, quote);
  }

  /**
   * Pay a `mist.receive` owner inside MIST: a note owned by the recipient,
   * whose opening is sealed to their inbox key. Returns the sealed envelope
   * for delivery.
   */
  async payPrivately(receive: MistReceive, amount: bigint, quote: RelayQuote): Promise<{ txHash: Hex; envelope: Envelope }> {
    if (receive.reserve.toLowerCase() !== this.reserve.toLowerCase()) throw new Error('That name receives on another MIST deployment.');
    if (quote.covers < 2) throw new Error('A private payment takes a private-send fee quote.');
    const t = termsOf(quote);
    if (amount + t.swapToFeeAmount > this.getShieldedBalance()) throw new Error('That and the relay fee are more than your shielded balance.');
    await this.ensureMember();
    // First the fee: a withdrawal through the RelayRouter to the relayer.
    await this.client.spend({
      id: ME,
      reserve: this.reserve,
      amount: 0n,
      withdraw: t.swapToFeeAmount,
      withdrawTo: getAddress(quote.router),
      txPayload: BigInt(quote.payload),
    });
    // Then the payment: a note owned by the recipient, which the fee paid for.
    payNextSendWith(quote.payload);
    const blinding = rand();
    const { receipt } = await this.client.spend({ id: ME, reserve: this.reserve, amount, to: ownerName(receive.owner), blindingA: blinding });
    const note = this.client.notes.find((n) => n.blinding === blinding && n.kind === 'received');
    if (!note?.hash) throw new Error('The payment went through, but its note was not found in the receipt.');
    // The recipient's note is theirs to keep, not ours.
    this.client.notes = this.client.notes.filter((n) => n !== note);
    const opening: NoteOpening = { reserve: note.reserve, amount: note.amount.toString(), blinding, hash: note.hash, txIndex: note.txIndex };
    return { txHash: receipt.transactionHash, envelope: await seal(receive.inbox, opening) };
  }
}
