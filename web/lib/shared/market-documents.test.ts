import { describe, expect, it } from 'vitest';
import { bytesToHex, encodeAbiParameters, keccak256, stringToHex, toHex, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';
import { checkReveal, documentHash, openDocument, sealDocument, validateOpening, type DocumentOpening } from './market-documents';
import { inboxKeys, type Envelope } from './receive';

const customerKey = generatePrivateKey();
const providerKey = generatePrivateKey();
const customer = privateKeyToAddress(customerKey);
const provider = privateKeyToAddress(providerKey);
const customerInbox = inboxKeys(customerKey);
const providerInbox = inboxKeys(providerKey);
const inboxes = { customer: bytesToHex(customerInbox.publicKey), provider: bytesToHex(providerInbox.publicKey) };
const outsider = inboxKeys(generatePrivateKey());

const brief = () => sealDocument({ kind: 'brief', jobId: 0n, customer, provider, body: 'Summarize https://arxiv.org/abs/1 for engineers. ✓', inboxes });
const delivery = (jobId = 7n) => sealDocument({ kind: 'delivery', jobId, customer, provider, body: 'Summary: it works.', inboxes });

/** Flips one hex digit of a field. */
const flip = (h: Hex, at = 10): Hex => (h.slice(0, at) + (h[at] === '0' ? '1' : '0') + h.slice(at + 1)) as Hex;

describe('documentHash', () => {
  it('is the Solidity abi.encode commitment the Escrow stores', () => {
    const o: DocumentOpening = { v: 1, kind: 'delivery', jobId: '7', customer, provider, salt: toHex(1n, { size: 32 }), body: 'hello' };
    const expected = keccak256(
      encodeAbiParameters(
        [{ type: 'bytes32' }, { type: 'uint8' }, { type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'bytes32' }, { type: 'bytes32' }],
        [keccak256(stringToHex('mist.market.document.v1')), 2, 7n, customer, provider, toHex(1n, { size: 32 }), keccak256(stringToHex('hello'))],
      ),
    );
    expect(documentHash(o)).toBe(expected);
  });

  it('changes with every committed field', async () => {
    const { opening, hash } = await delivery();
    const variants: Partial<DocumentOpening>[] = [
      { kind: 'response' },
      { jobId: '8' },
      { customer: provider },
      { provider: customer },
      { salt: flip(opening.salt) },
      { body: opening.body + ' ' },
    ];
    for (const v of variants) expect(documentHash({ ...opening, ...v })).not.toBe(hash);
  });

  it('salts every document, so equal bodies hash apart', async () => {
    const [a, b] = await Promise.all([delivery(), delivery()]);
    expect(a.opening.salt).not.toBe(b.opening.salt);
    expect(a.hash).not.toBe(b.hash);
  });
});

describe('sealDocument and openDocument', () => {
  it('round-trips for both the Customer and the Provider', async () => {
    const { hash, opening, envelopes } = await brief();
    expect(await openDocument(customerInbox.secretKey, envelopes.customer, hash)).toEqual(opening);
    expect(await openDocument(providerInbox.secretKey, envelopes.provider, hash)).toEqual(opening);
    expect(opening.body).toBe('Summarize https://arxiv.org/abs/1 for engineers. ✓');
    expect(opening.jobId).toBe('0');
  });

  it('opens nothing for another key or the other party\'s envelope', async () => {
    const { hash, envelopes } = await brief();
    expect(await openDocument(outsider.secretKey, envelopes.customer, hash)).toBeNull();
    expect(await openDocument(outsider.secretKey, envelopes.provider, hash)).toBeNull();
    expect(await openDocument(customerInbox.secretKey, envelopes.provider, hash)).toBeNull();
    expect(await openDocument(providerInbox.secretKey, envelopes.customer, hash)).toBeNull();
  });

  it('rejects an envelope that does not match the on-chain hash', async () => {
    const a = await delivery();
    const b = await delivery();
    // A genuine envelope for another document, offered under this hash.
    expect(await openDocument(customerInbox.secretKey, b.envelopes.customer, a.hash)).toBeNull();
    expect(await openDocument(customerInbox.secretKey, a.envelopes.customer, a.hash.toUpperCase().replace('0X', '0x') as Hex)).toEqual(a.opening);
  });

  it('detects tampered ciphertext, IV or KEM ciphertext', async () => {
    const { hash, envelopes } = await delivery();
    const e = envelopes.provider;
    const tampered: Envelope[] = [
      { ...e, ct: flip(e.ct) },
      { ...e, ct: flip(e.ct, e.ct.length - 1) },
      { ...e, iv: flip(e.iv) },
      { ...e, kem: flip(e.kem) },
    ];
    for (const t of tampered) expect(await openDocument(providerInbox.secretKey, t, hash)).toBeNull();
  });

  it('rejects a well-sealed opening that names a different document', async () => {
    const { hash, opening } = await delivery();
    // The author seals one body to the counterparty but commits to another.
    const { seal } = await import('./receive');
    const swapped = await seal(inboxes.customer, { ...opening, body: 'Something else.' });
    expect(await openDocument(customerInbox.secretKey, swapped, hash)).toBeNull();
  });

  it('refuses malformed documents', async () => {
    await expect(sealDocument({ kind: 'brief', jobId: 3n, customer, provider, body: 'x', inboxes })).rejects.toThrow(/brief has jobId 0/);
    await expect(sealDocument({ kind: 'delivery', jobId: 0n, customer, provider, body: 'x', inboxes })).rejects.toThrow(/brief has jobId 0/);
    await expect(sealDocument({ kind: 'delivery', jobId: 1n, customer, provider, body: '  ', inboxes })).rejects.toThrow(/body is required/);
    await expect(sealDocument({ kind: 'delivery', jobId: 1n, customer, provider, body: 'é'.repeat(32 * 1024 + 1), inboxes })).rejects.toThrow(/at most/);
  });
});

describe('checkReveal', () => {
  const job = { jobId: 7n, customer, provider };

  it('accepts a revealed brief and Delivery against the Job and its on-chain hashes', async () => {
    const b = await brief();
    const d = await delivery();
    expect(checkReveal(b.opening, job, b.hash)).toBe(true);
    expect(checkReveal(d.opening, job, d.hash)).toBe(true);
  });

  it('rejects a reveal whose body, salt or kind was altered', async () => {
    const { opening, hash } = await delivery();
    expect(checkReveal({ ...opening, body: 'Summary: it works!' }, job, hash)).toBe(false);
    expect(checkReveal({ ...opening, salt: flip(opening.salt) }, job, hash)).toBe(false);
    expect(checkReveal({ ...opening, kind: 'response' }, job, hash)).toBe(false);
  });

  it('rejects a document from another Job or between other parties', async () => {
    const { opening, hash } = await delivery(6n);
    expect(checkReveal(opening, job, hash)).toBe(false);
    const own = await delivery();
    const other = privateKeyToAddress(generatePrivateKey());
    expect(checkReveal(own.opening, { ...job, customer: other }, own.hash)).toBe(false);
    expect(checkReveal(own.opening, { ...job, provider: other }, own.hash)).toBe(false);
  });

  it('rejects a genuine document offered for a different on-chain hash', async () => {
    const a = await delivery();
    const b = await delivery();
    expect(checkReveal(a.opening, job, b.hash)).toBe(false);
  });

  it('accepts lowercase addresses as the chain returns them', async () => {
    const { opening, hash } = await delivery();
    expect(checkReveal(opening, { jobId: 7n, customer: customer.toLowerCase() as Hex, provider: provider.toLowerCase() as Hex }, hash)).toBe(true);
  });
});

describe('validateOpening', () => {
  it('checksums addresses and rejects bad fields', async () => {
    const { opening } = await delivery();
    const lower = { ...opening, customer: opening.customer.toLowerCase() };
    const r = validateOpening(lower);
    expect('opening' in r && r.opening.customer).toBe(customer);
    for (const bad of [{ v: 2 }, { kind: 'dispute' }, { jobId: '07' }, { jobId: '-1' }, { customer: '0x12' }, { salt: '0x12' }, { body: 3 }]) {
      expect('error' in validateOpening({ ...opening, ...bad })).toBe(true);
    }
    expect('error' in validateOpening(null)).toBe(true);
  });
});
