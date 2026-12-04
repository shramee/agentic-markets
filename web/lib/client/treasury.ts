// MistTreasuryService: the user's private treasury. Notes, proofs and the
// MIST secret stay in this browser; the server only relays the proofs.
import { bytesToHex, getAddress, hexToBytes, isAddress, type Hex } from 'viem';
import { rand, type ManagerApproval, type MistClient } from '@mistcash/sdk';
import { ownerName, seal, type Envelope, type MistReceive, type NoteOpening } from '@/lib/shared/receive';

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
   * the chain sees the Chamber paying `to`, not which deposit or whose.
   */
  async withdraw(to: Hex, amount: bigint): Promise<Hex> {
    if (!isAddress(to)) throw new Error(`Not an address: ${to}`);
    if (amount <= 0n) throw new Error('Enter an amount above zero.');
    if (amount > this.getShieldedBalance()) throw new Error('That is more than your shielded balance.');
    await this.ensureMember();
    const { receipt } = await this.client.spend({ id: ME, reserve: this.reserve, amount: 0n, withdraw: amount, withdrawTo: getAddress(to) });
    return receipt.transactionHash;
  }

  /** Fund an agent: a withdrawal into its EOA. */
  fundAgentWallet(agentAddress: Hex, amount: bigint): Promise<Hex> {
    return this.withdraw(agentAddress, amount);
  }

  /**
   * Pay a `mist.receive` owner inside MIST: a note owned by the recipient,
   * whose opening is sealed to their inbox key. Returns the sealed envelope
   * for delivery.
   */
  async payPrivately(receive: MistReceive, amount: bigint): Promise<{ txHash: Hex; envelope: Envelope }> {
    if (receive.reserve.toLowerCase() !== this.reserve.toLowerCase()) throw new Error('That name receives on another MIST deployment.');
    await this.ensureMember();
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
