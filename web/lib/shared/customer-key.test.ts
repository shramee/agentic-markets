import { describe, expect, it } from 'vitest';
import { bytesToHex, concat, keccak256, parseEther, toHex } from 'viem';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';
import { customerKey, fundingNeeded } from './customer-key';
import { openDocument, sealDocument } from './market-documents';
import { inboxKeys } from './receive';

const secret = '1234567890123456789012345678901234567890';

describe('customerKey', () => {
  it('derives the same key from the same secret and index', () => {
    expect(customerKey(secret, 3)).toBe(customerKey(BigInt(secret), 3));
  });

  it('is keccak256 of the domain, the secret and the index, as a valid key', () => {
    const h = BigInt(keccak256(concat([toHex('mist.market.customer.v1'), toHex(BigInt(secret), { size: 32 }), toHex(0, { size: 32 })])));
    const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    expect(BigInt(customerKey(secret, 0))).toBe((h % (n - 1n)) + 1n);
    expect(() => privateKeyToAddress(customerKey(secret, 0))).not.toThrow();
  });

  it('gives every Job and every secret an unrelated address', () => {
    const addresses = new Set<string>();
    for (const s of [secret, '42']) for (let i = 0; i < 20; i++) addresses.add(privateKeyToAddress(customerKey(s, i)));
    expect(addresses.size).toBe(40);
  });

  it('refuses a negative or fractional index', () => {
    expect(() => customerKey(secret, -1)).toThrow();
    expect(() => customerKey(secret, 1.5)).toThrow();
  });

  it('re-derives the inbox that opens a brief sealed to the key', async () => {
    const key = customerKey(secret, 7);
    const provider = generatePrivateKey();
    const sealed = await sealDocument({
      kind: 'brief',
      jobId: 0n,
      customer: privateKeyToAddress(key),
      provider: privateKeyToAddress(provider),
      body: 'Translate the attached README into Spanish.',
      inboxes: { customer: bytesToHex(inboxKeys(key).publicKey), provider: bytesToHex(inboxKeys(provider).publicKey) },
    });
    const again = inboxKeys(customerKey(secret, 7)).secretKey;
    expect((await openDocument(again, sealed.envelopes.customer, 'brief', sealed.hash))?.body).toBe('Translate the attached README into Spanish.');
    expect(await openDocument(inboxKeys(customerKey(secret, 8)).secretKey, sealed.envelopes.customer, 'brief', sealed.hash)).toBeNull();
  });
});

describe('fundingNeeded', () => {
  const price = 5_000_000n;

  it('withdraws the price and gas to a fresh key', () => {
    expect(fundingNeeded(price, { usdc: 0n, native: 0n }, '1')).toEqual({ amount: price, gas: '1', withdraw: true });
  });

  it('brings only the rest of the price to a key holding part of it', () => {
    expect(fundingNeeded(price, { usdc: 2_000_000n, native: parseEther('1') }, '1')).toEqual({ amount: 3_000_000n, gas: '0', withdraw: true });
  });

  it('tops up gas below half the amount', () => {
    expect(fundingNeeded(price, { usdc: price, native: parseEther('0.49') }, '1')).toEqual({ amount: 0n, gas: '1', withdraw: true });
    expect(fundingNeeded(price, { usdc: price, native: parseEther('0.5') }, '1')).toEqual({ amount: 0n, gas: '0', withdraw: false });
  });

  it('withdraws nothing for a key already holding the price and gas', () => {
    expect(fundingNeeded(Number(price), { usdc: price + 1n, native: parseEther('2') }, '1').withdraw).toBe(false);
  });
});
