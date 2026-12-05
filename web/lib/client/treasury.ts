// MistTreasuryService: the user's private treasury. Notes, proofs and the
// MIST secret stay in this browser; the server only relays the proofs. Each
// spend pays its relay out of itself: it withdraws the quote's `maxIn` to the
// RelayRouter, which swaps it on Uniswap for the relayer's fee.
import { bytesToHex, getAddress, hexToBytes, isAddress, type Hex } from 'viem';
import { rand, type ManagerApproval, type MistClient } from '@mistcash/sdk';
import { ownerName, seal, type Envelope, type MistReceive, type NoteOpening } from '@/lib/shared/receive';
import { orderOf, type RelayQuote } from '@/lib/shared/relay';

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

  /** Spendable shielded balance, in USDC base units. */
  getShieldedBalance(): bigint {
    return this.client.total(this.client.unspent(this.reserve, ME));
  }

  /**
   * One ZK spend from the treasury to any address, submitted by the relayer:
   * the chain sees the Chamber paying `to`, not which deposit or whose. `to`
   * gets `amount`, the quote's gas, and whatever of `maxIn` the swap leaves.
   */
  async withdraw(to: Hex, amount: bigint, quote: RelayQuote): Promise<Hex> {
    if (!isAddress(to)) throw new Error(`Not an address: ${to}`);
    const order = orderOf(quote);
    if (order.recipient.toLowerCase() !== to.toLowerCase()) throw new Error('That quote pays another address.');
    if (amount < 0n || amount + order.gas === 0n) throw new Error('Enter an amount above zero.');
    if (amount + order.maxIn > this.getShieldedBalance()) throw new Error('That and the relay fee are more than your shielded balance.');
    await this.ensureMember();
    const { receipt } = await this.client.spend({
      id: ME,
      reserve: this.reserve,
      amount: 0n,
      withdraw: amount + order.maxIn,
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
    const order = orderOf(quote);
    if (BigInt(order.recipient) !== 0n || order.gas !== 0n) throw new Error('A private payment takes a fee-only quote.');
    if (amount + order.maxIn > this.getShieldedBalance()) throw new Error('That and the relay fee are more than your shielded balance.');
    await this.ensureMember();
    const blinding = rand();
    // The note goes to the recipient; only the relay fee leaves MIST, to the router.
    const { receipt } = await this.client.spend({
      id: ME,
      reserve: this.reserve,
      amount,
      to: ownerName(receive.owner),
      blindingA: blinding,
      withdraw: order.maxIn,
      withdrawTo: getAddress(quote.router),
      txPayload: BigInt(quote.payload),
    });
    const note = this.client.notes.find((n) => n.blinding === blinding && n.kind === 'received');
    if (!note?.hash) throw new Error('The payment went through, but its note was not found in the receipt.');
    // The recipient's note is theirs to keep, not ours.
    this.client.notes = this.client.notes.filter((n) => n !== note);
    const opening: NoteOpening = { reserve: note.reserve, amount: note.amount.toString(), blinding, hash: note.hash, txIndex: note.txIndex };
    return { txHash: receipt.transactionHash, envelope: await seal(receive.inbox, opening) };
  }
}
