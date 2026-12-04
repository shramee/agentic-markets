import { encodeFunctionData, isAddress, parseEther, type Hex } from 'viem';
import { faucetAbi, mistChain, sendFrom } from '@/lib/server/chain';
import { env } from '@/lib/server/env';
import { HttpError, body, handle, json } from '@/lib/server/http';
import { toUnits } from '@/lib/shared/config';

/** Test USDC, plus gas on a dev chain for wallets that have none. */
export const POST = handle(async (req: Request) => {
  const { address, amount = '100' } = await body<{ address: Hex; amount?: string }>(req);
  if (!isAddress(address)) throw new HttpError(400, 'Not an address.');
  const units = toUnits(amount);
  if (units <= 0n || units > toUnits(1000)) throw new HttpError(400, 'The faucet gives up to 1000 USDC at a time.');
  const { relayer, publicClient } = mistChain();
  const sent = await sendFrom(relayer, {
    to: env().book.token,
    data: encodeFunctionData({ abi: faucetAbi, functionName: 'faucet', args: [address, units] }),
  });
  if (env().devWallet && (await publicClient.getBalance({ address })) < parseEther('0.1')) {
    await sendFrom(relayer, { to: address, value: parseEther('1') });
  }
  return json({ txHash: sent.receipt.transactionHash });
});
