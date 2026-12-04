// A paid API for trying `pay_x402`: answers 402 with x402 payment
// requirements until the request carries an X-PAYMENT header naming a USDC
// transfer of the price to the payee, settled on chain and not used before.
import { erc20Abi, isAddressEqual, parseEventLogs, type Hex } from 'viem';
import { mistChain } from '@/lib/server/chain';
import { db, now } from '@/lib/server/db';
import { env } from '@/lib/server/env';
import { json } from '@/lib/server/http';

const PRICE = 10_000n; // 0.01 USDC

const FACTS: Record<string, () => unknown> = {
  weather: () => ({ city: 'Lisbon', tempC: 17 + Math.round(Math.random() * 6), sky: 'clear' }),
  quote: () => ({ quote: 'Privacy is the power to selectively reveal oneself to the world.', by: 'Eric Hughes' }),
  price: () => ({ pair: 'HBAR/USD', price: (0.07 + Math.random() * 0.01).toFixed(4) }),
};

function requirements(resource: string) {
  const e = env();
  return {
    scheme: 'exact',
    network: `eip155:${e.chainId}`,
    maxAmountRequired: PRICE.toString(),
    resource,
    description: 'One answer from the demo data API.',
    mimeType: 'application/json',
    payTo: e.x402PayTo,
    maxTimeoutSeconds: 300,
    asset: e.book.token,
    extra: { name: 'USDC', decimals: 6, settlement: 'transfer-tx' },
  };
}

function paymentRequired(resource: string, error: string) {
  return json({ x402Version: 1, error, accepts: [requirements(resource)] }, { status: 402 });
}

export async function GET(req: Request, ctx: { params: Promise<{ topic: string }> }) {
  const { topic } = await ctx.params;
  const fact = FACTS[topic];
  if (!fact) return json({ error: `Unknown topic. Try: ${Object.keys(FACTS).join(', ')}` }, { status: 404 });
  const payTo = env().x402PayTo;
  if (!payTo) return json({ error: 'X402_PAY_TO is not set.' }, { status: 500 });
  const resource = new URL(req.url).pathname;

  const header = req.headers.get('x-payment');
  if (!header) return paymentRequired(resource, 'X-PAYMENT header is required');
  let txHash: Hex;
  try {
    const p = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
    txHash = p.payload.txHash;
    if (!/^0x[0-9a-f]{64}$/i.test(txHash)) throw new Error();
  } catch {
    return paymentRequired(resource, 'Malformed X-PAYMENT header');
  }

  const receipt = await mistChain().publicClient.getTransactionReceipt({ hash: txHash }).catch(() => null);
  if (!receipt || receipt.status !== 'success') return paymentRequired(resource, 'Payment transaction not found');
  const paid = parseEventLogs({ abi: erc20Abi, logs: receipt.logs, eventName: 'Transfer' })
    .filter((l) => isAddressEqual(l.address, env().book.token) && isAddressEqual(l.args.to, payTo))
    .reduce((s, l) => s + l.args.value, 0n);
  if (paid < PRICE) return paymentRequired(resource, 'Payment below the price');
  const fresh = db().prepare('INSERT OR IGNORE INTO x402_payments (tx_hash, resource, created_at) VALUES (?, ?, ?)').run(txHash.toLowerCase(), resource, now());
  if (fresh.changes === 0) return paymentRequired(resource, 'Payment already used');

  const settlement = Buffer.from(JSON.stringify({ success: true, transaction: txHash, network: `eip155:${env().chainId}` })).toString('base64');
  return json({ topic, data: fact() }, { headers: { 'x-payment-response': settlement } });
}
