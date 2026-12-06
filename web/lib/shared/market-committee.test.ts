import { describe, expect, it } from 'vitest';
import { bytesToHex, decodeFunctionData, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';
import { DOCUMENT_FIELDS, canRule, documentSlots, prepareRuling, rulingSplit, verifyReveal } from './market-committee';
import { DOCUMENT_KINDS, sealDocument } from './market-documents';
import { escrowAbi } from './market-escrow';
import { inboxKeys } from './receive';

const customer = privateKeyToAddress(generatePrivateKey());
const provider = privateKeyToAddress(generatePrivateKey());
const inbox = () => bytesToHex(inboxKeys(generatePrivateKey()).publicKey);
const inboxes = { customer: inbox(), provider: inbox() };
const escrow: Hex = '0xe9F6140518Ea97C86f2Cc36c710A2e6abF946f81';
const zero = `0x${'00'.repeat(32)}` as Hex;

const job = (over: Record<string, unknown> = {}) =>
  ({
    id: '3',
    status: 'Disputed',
    customer,
    provider,
    price: '2500000',
    briefHash: zero,
    revisionHash: null,
    deliveryHash: null,
    responseHash: null,
    respondBy: 2_000_000_000,
    ...over,
  }) as never;

describe('DOCUMENT_FIELDS', () => {
  it('names a Job field for every document kind', () => {
    expect(Object.keys(DOCUMENT_FIELDS).sort()).toEqual([...DOCUMENT_KINDS].sort());
  });
});

describe('documentSlots', () => {
  it('lists the documents whose hash the Job records, lowercased, skipping unset and zero hashes', () => {
    const slots = documentSlots(job({ briefHash: `0x${'AB'.repeat(32)}`, deliveryHash: `0x${'cd'.repeat(32)}`, revisionHash: zero, disputeHash: `0x${'ef'.repeat(32)}` }));
    expect(slots).toEqual([
      { kind: 'brief', hash: `0x${'ab'.repeat(32)}` },
      { kind: 'delivery', hash: `0x${'cd'.repeat(32)}` },
      { kind: 'dispute', hash: `0x${'ef'.repeat(32)}` },
    ]);
  });
});

describe('verifyReveal', () => {
  it('is unrevealed without an opening, verified for the Job’s own document and a mismatch otherwise', async () => {
    const d = await sealDocument({ kind: 'delivery', jobId: 3n, customer, provider, body: 'The summary.', inboxes });
    const slot = { kind: 'delivery' as const, hash: d.hash };
    const j = job({ deliveryHash: d.hash });
    expect(verifyReveal(j, slot, null)).toBe('unrevealed');
    expect(verifyReveal(j, slot, d.opening)).toBe('verified');
    expect(verifyReveal(j, slot, { ...d.opening, body: 'Another summary.' })).toBe('mismatch');
    expect(verifyReveal(job({ id: '4' }), slot, d.opening)).toBe('mismatch');
    expect(verifyReveal(j, { kind: 'response', hash: d.hash }, d.opening)).toBe('mismatch');
  });
});

describe('verifyReveal of a Dispute statement', () => {
  it("matches the Job's disputeHash, and not another Job's, another kind's or an altered statement", async () => {
    const d = await sealDocument({ kind: 'dispute', jobId: 3n, customer, provider, body: 'The Delivery misses what the brief asked for.', inboxes });
    const j = job({ disputeHash: d.hash });
    const [slot] = documentSlots(j);
    expect(slot).toEqual({ kind: 'dispute', hash: d.hash });
    expect(verifyReveal(j, slot, null)).toBe('unrevealed');
    expect(verifyReveal(j, slot, d.opening)).toBe('verified');
    expect(verifyReveal(j, slot, { ...d.opening, body: 'Something else.' })).toBe('mismatch');
    expect(verifyReveal(job({ id: '4', disputeHash: d.hash }), slot, d.opening)).toBe('mismatch');
    expect(verifyReveal(j, { kind: 'response', hash: d.hash }, d.opening)).toBe('mismatch');
  });
});

describe('canRule', () => {
  it('needs a Dispute that has a response or a passed response window', () => {
    expect(canRule(job({ responseHash: `0x${'11'.repeat(32)}` }), 1)).toEqual({ ok: true });
    expect(canRule(job({ respondBy: 1000 }), 1000)).toMatchObject({ ok: false });
    expect(canRule(job({ respondBy: 1000 }), 1001)).toEqual({ ok: true });
    expect(canRule(job({ status: 'Ruled' }), 1)).toMatchObject({ ok: false, reason: expect.stringContaining('already ruled') });
    expect(canRule(job({ status: 'Delivered' }), 1)).toMatchObject({ ok: false });
  });
});

describe('rulingSplit', () => {
  it('gives the Customer the share rounded down with no fee, and the Provider the rest less 25%', () => {
    expect(rulingSplit('2500000', 4000)).toEqual({ toCustomer: 1_000_000n, providerShare: 1_500_000n, fee: 375_000n, toProvider: 1_125_000n });
    expect(rulingSplit(10n, 3333)).toEqual({ toCustomer: 3n, providerShare: 7n, fee: 1n, toProvider: 6n });
    expect(rulingSplit(100n, 0)).toMatchObject({ toCustomer: 0n, toProvider: 75n });
    expect(rulingSplit(100n, 10_000)).toMatchObject({ toCustomer: 100n, toProvider: 0n, fee: 0n });
  });
});

describe('prepareRuling', () => {
  const base = { job: job(), escrow, committeeAccount: '0.0.11752175' };

  it('encodes rule(jobId, customerBps, reason) and the command that signs it from the Committee account', () => {
    const r = prepareRuling({ ...base, customerBps: 4000, reason: '  Half the sections were missing.  ' });
    if (!('ruling' in r)) throw new Error(r.error);
    const decoded = decodeFunctionData({ abi: escrowAbi, data: r.ruling.calldata });
    expect(decoded.functionName).toBe('rule');
    expect(decoded.args).toEqual([3n, 4000, 'Half the sections were missing.']);
    expect(r.ruling.command).toBe(`node scripts/committee/committee.mjs execute .dev/committee-keys.json 0.0.11752175 ${escrow} ${r.ruling.calldata}`);
    expect(r.ruling.split.toCustomer).toBe(1_000_000n);
  });

  it('refuses a share outside 0 to 10000, a fraction, an empty reason and an oversized one', () => {
    for (const customerBps of [-1, 10_001, 12.5, Number.NaN]) expect('error' in prepareRuling({ ...base, customerBps, reason: 'x' })).toBe(true);
    expect('error' in prepareRuling({ ...base, customerBps: 5000, reason: '   ' })).toBe(true);
    expect('error' in prepareRuling({ ...base, customerBps: 5000, reason: 'é'.repeat(513) })).toBe(true);
    expect('ruling' in prepareRuling({ ...base, customerBps: 0, reason: 'x' })).toBe(true);
    expect('ruling' in prepareRuling({ ...base, customerBps: 10_000, reason: 'x' })).toBe(true);
  });
});
