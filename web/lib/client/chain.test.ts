import { describe, expect, it } from 'vitest';
import { sendAfterPrevious } from './chain';

describe('sendAfterPrevious', () => {
  it('retries a send whose gas estimate reverted on stale state, then returns its hash', async () => {
    let calls = 0;
    const send = async () => {
      if (++calls < 3) throw new Error('Execution reverted with reason: TestUSDC: allowance.');
      return '0xabc' as const;
    };
    await expect(sendAfterPrevious(send, { delayMs: 0 })).resolves.toBe('0xabc');
    expect(calls).toBe(3);
  });

  it('throws a revert that persists after the last try', async () => {
    let calls = 0;
    const send = async (): Promise<`0x${string}`> => {
      calls++;
      throw new Error('execution reverted');
    };
    await expect(sendAfterPrevious(send, { tries: 2, delayMs: 0 })).rejects.toThrow('execution reverted');
    expect(calls).toBe(2);
  });

  it('throws any other error at once', async () => {
    let calls = 0;
    const send = async (): Promise<`0x${string}`> => {
      calls++;
      throw new Error('insufficient funds for gas');
    };
    await expect(sendAfterPrevious(send, { delayMs: 0 })).rejects.toThrow('insufficient funds');
    expect(calls).toBe(1);
  });
});
