import { toHex, type Hex } from 'viem';
import { namehash, normalize, packetToBytes } from 'viem/ens';

const LABEL = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/;

/** A subname label: 3–32 of a-z, 0-9 and inner hyphens. */
export function validLabel(label: string): boolean {
  return LABEL.test(label);
}

export function subname(label: string, parent: string): string {
  return `${label}.${parent}`;
}

/** DNS wire format of a dotted name, as ENSv2 resolvers and the Universal Resolver take it. */
export function dnsEncode(name: string): Hex {
  return toHex(packetToBytes(name));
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

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** `<project>-<device>` from the agent path's last folder and the device name, as a valid name. */
export function hostName(device: string, path: string): string {
  const project = slug(path.split(/[\\/]/).filter(Boolean).pop() ?? '') || 'agent';
  const host = slug(device.split('.')[0]) || 'host';
  const name = `${project.slice(0, 20)}-${host.slice(0, 11)}`.replace(/-+$/, '');
  return name.length >= 3 ? name : `${name}-agent`;
}

export { namehash };
