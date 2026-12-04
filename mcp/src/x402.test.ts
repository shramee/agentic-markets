import { describe, expect, it, vi } from 'vitest';
import { payX402, toDecimal } from './x402.js';

const requirement = {
  scheme: 'exact',
  network: 'eip155:31337',
  maxAmountRequired: '10000',
  resource: '/paid',
  payTo: '0xa0Ee7A142d267C1f36714E4a8F75612F20a79720',
  asset: '0x610178dA211FEF7D417bC0e6FeD39F05609AD788',
  extra: { decimals: 6 },
};

describe('toDecimal', () => {
  it('formats base units', () => {
    expect(toDecimal('10000', 6)).toBe('0.01');
    expect(toDecimal('1500000', 6)).toBe('1.5');
    expect(toDecimal('2000000', 6)).toBe('2');
  });
});

describe('payX402', () => {
  it('returns a free resource without paying', async () => {
    const call = vi.fn();
    const f = vi.fn(async () => new Response('free', { status: 200 }));
    const r = await payX402(call, { url: 'http://x/free' }, f as never);
    expect(r).toEqual({ status: 200, body: 'free' });
    expect(call).not.toHaveBeenCalled();
  });

  it('settles a 402 through the API and retries with X-PAYMENT', async () => {
    const call = vi.fn(async () => ({ txHash: '0xabc' }));
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ x402Version: 1, accepts: [requirement] }), { status: 402 }))
      .mockResolvedValueOnce(
        new Response('{"data":1}', { status: 200, headers: { 'x-payment-response': btoa(JSON.stringify({ success: true })) } }),
      );
    const r = await payX402(call as never, { url: 'http://x/paid' }, f);
    expect(call).toHaveBeenCalledWith('POST', '/api/mcp/sign-and-send', { type: 'x402', to: requirement.payTo, amountUsdc: '0.01' });
    const header = (f.mock.calls[1][1] as RequestInit).headers as Record<string, string>;
    expect(JSON.parse(atob(header['X-PAYMENT']))).toEqual({ x402Version: 1, scheme: 'exact', network: 'eip155:31337', payload: { txHash: '0xabc' } });
    expect(r.status).toBe(200);
    expect(r.paid).toEqual({ txHash: '0xabc', amountUsdc: '0.01', payTo: requirement.payTo });
    expect(r.paymentResponse).toEqual({ success: true });
  });

  it('refuses a 402 with nothing payable', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ accepts: [] }), { status: 402 }));
    await expect(payX402(vi.fn() as never, { url: 'http://x' }, f as never)).rejects.toThrow(/no accepts|payable/);
  });
});
