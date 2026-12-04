// x402: request a resource; on HTTP 402, settle the first requirement this
// agent can pay through the API (policy-checked, signed server-side), then
// retry with the X-PAYMENT header naming the settlement.
import type { Api } from './api.js';

export interface PaymentRequirement {
  scheme: string;
  network: string;
  maxAmountRequired: string;
  resource: string;
  payTo: string;
  asset: string;
  description?: string;
  extra?: { decimals?: number; name?: string };
}

export interface X402Result {
  status: number;
  body: string;
  paid?: { txHash: string; amountUsdc: string; payTo: string };
  paymentResponse?: unknown;
}

export function toDecimal(units: string, decimals: number): string {
  const v = BigInt(units);
  const base = 10n ** BigInt(decimals);
  const frac = (v % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${v / base}.${frac}` : `${v / base}`;
}

const MAX_BODY = 20_000;

export async function payX402(
  call: Api,
  input: { url: string; method?: string; body?: string; headers?: Record<string, string> },
  f: typeof fetch = fetch,
): Promise<X402Result> {
  const init = (extra: Record<string, string> = {}): RequestInit => ({
    method: input.method ?? 'GET',
    headers: { ...(input.body ? { 'content-type': 'application/json' } : {}), ...input.headers, ...extra },
    body: input.body,
  });
  const first = await f(input.url, init());
  if (first.status !== 402) return { status: first.status, body: (await first.text()).slice(0, MAX_BODY) };

  const challenge = (await first.json().catch(() => null)) as { accepts?: PaymentRequirement[]; error?: string } | null;
  const req = challenge?.accepts?.find((a) => a.scheme === 'exact' && a.payTo && a.maxAmountRequired);
  if (!req) throw new Error(`402 without a payable requirement: ${challenge?.error ?? 'no accepts'}`);
  const amountUsdc = toDecimal(req.maxAmountRequired, req.extra?.decimals ?? 6);

  const { txHash } = await call<{ txHash: string }>('POST', '/api/mcp/sign-and-send', { type: 'x402', to: req.payTo, amountUsdc });
  const payment = Buffer.from(JSON.stringify({ x402Version: 1, scheme: req.scheme, network: req.network, payload: { txHash } })).toString('base64');
  const second = await f(input.url, init({ 'X-PAYMENT': payment }));
  const header = second.headers.get('x-payment-response');
  let paymentResponse: unknown;
  try {
    paymentResponse = header ? JSON.parse(Buffer.from(header, 'base64').toString('utf8')) : undefined;
  } catch {
    paymentResponse = header;
  }
  return {
    status: second.status,
    body: (await second.text()).slice(0, MAX_BODY),
    paid: { txHash, amountUsdc, payTo: req.payTo },
    paymentResponse,
  };
}
