import { describe, expect, it } from 'vitest';
import { jobStatusName, termsMatch, termsMismatch } from './market-provider';

const show = (p: bigint) => `${Number(p) / 1e6} USDC`;
const services = [
  { title: 'Translate', price: 2_500_000, deliveryHours: 48 },
  { title: 'Proofread', price: '1000000', deliveryHours: 24 },
];

describe('jobStatusName', () => {
  it('maps the Escrow enum', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map(jobStatusName)).toEqual(['None', 'Funded', 'Accepted', 'Declined', 'Refunded', 'Delivered', 'Released', 'Disputed', 'Ruled']);
    expect(jobStatusName(9)).toBe('None');
  });
});

describe('termsMismatch', () => {
  it('passes a Job that carries the price and delivery time of one Service', () => {
    expect(termsMismatch({ price: 2_500_000n, deliveryTime: 48n * 3600n }, services, show)).toBeNull();
    expect(termsMismatch({ price: 1_000_000n, deliveryTime: 24n * 3600n }, services, show)).toBeNull();
    expect(termsMatch({ price: 1_000_000n, deliveryTime: 24n * 3600n }, services)).toBe(true);
  });

  it('refuses a lower price, naming both sides', () => {
    const m = termsMismatch({ price: 1n, deliveryTime: 48n * 3600n }, services, show)!;
    expect(m).toContain('0.000001 USDC, 48h');
    expect(m).toContain('"Translate" at 2.5 USDC in 48h');
  });

  it('refuses a price of one Service with the delivery time of the other', () => {
    expect(termsMismatch({ price: 2_500_000n, deliveryTime: 24n * 3600n }, services, show)).not.toBeNull();
  });

  it('refuses a delivery time off by a second', () => {
    expect(termsMatch({ price: 2_500_000n, deliveryTime: 48n * 3600n + 1n }, services)).toBe(false);
  });

  it('refuses every Job when the Agent has no Service', () => {
    expect(termsMismatch({ price: 1n, deliveryTime: 3600n }, [], show)).toContain('match none of your Services (none)');
  });
});
