import { formatEther } from 'viem';
import { useMist } from '@/lib/client/MistProvider';
import { formatToken, toUnits } from '@/lib/shared/config';

export const native = (wei: bigint) => Number(formatEther(wei)).toLocaleString(undefined, { maximumFractionDigits: 4 });

export const short = (a: string, n = 4) => (a.length > 2 * n + 4 ? `${a.slice(0, n + 2)}…${a.slice(-n)}` : a);

/** The deployment's token: format and parse amounts with its on-chain decimals. */
export function useToken() {
  const { decimals, symbol } = useMist().config.token;
  return {
    decimals,
    symbol,
    format: (units: bigint | number | string, digits = 2) => formatToken(units, decimals, digits),
    /** "12.5" -> base units, or null when the input is not an amount. */
    parse: (amount: string): bigint | null => {
      try {
        return toUnits(amount || '0', decimals);
      } catch {
        return null;
      }
    },
  };
}
