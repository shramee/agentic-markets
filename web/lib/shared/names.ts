import { namehash, normalize } from 'viem/ens';

const LABEL = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/;

/** A subname label: 3–32 of a-z, 0-9 and inner hyphens. */
export function validLabel(label: string): boolean {
  return LABEL.test(label);
}

export function subname(label: string, parent: string): string {
  return `${label}.${parent}`;
}

/** Normalized name, or null when it is not a valid .eth name. */
export function normalizeName(name: string): string | null {
  try {
    const n = normalize(name.trim());
    return n.endsWith('.eth') && n.length > 4 ? n : null;
  } catch {
    return null;
  }
}

export { namehash };
