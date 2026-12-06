// An Agent's write to the MarketEscrow: its EOA signs, and an empty gas tank
// is named as the reason it fails. Escrow calls spend gas only, never tokens.
import 'server-only';
import { encodeFunctionData, type ContractFunctionArgs, type ContractFunctionName, type Hex } from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import { escrowAbi } from '../../shared/market-escrow';
import { sendFrom } from '../chain';
import { marketEnv } from '../env';
import { withGas } from './payments';

type EscrowWrite = ContractFunctionName<typeof escrowAbi, 'nonpayable'>;

/** Sends one Escrow call from `account` and resolves with its hash once it is mined. */
export async function escrowWrite<F extends EscrowWrite>(account: PrivateKeyAccount, functionName: F, args: ContractFunctionArgs<typeof escrowAbi, 'nonpayable', F>): Promise<Hex> {
  const data = encodeFunctionData({ abi: escrowAbi, functionName, args } as never);
  const { receipt } = await withGas(() => sendFrom(account, { to: marketEnv().escrow, data }));
  return receipt.transactionHash;
}
