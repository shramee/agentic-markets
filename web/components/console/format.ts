import { formatEther, formatUnits } from 'viem';

export const usdc = (units: bigint | number, digits = 2) =>
  Number(formatUnits(BigInt(units), 6)).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: 6 });

export const native = (wei: bigint) => Number(formatEther(wei)).toLocaleString(undefined, { maximumFractionDigits: 4 });

export const short = (a: string, n = 4) => (a.length > 2 * n + 4 ? `${a.slice(0, n + 2)}…${a.slice(-n)}` : a);
