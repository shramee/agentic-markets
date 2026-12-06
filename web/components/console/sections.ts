import type { PublicConfig } from '@/lib/shared/config';

export const SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'treasury', label: 'Treasury' },
  { id: 'agents', label: 'Agents' },
  { id: 'hire', label: 'Hire' },
  { id: 'jobs', label: 'Jobs' },
  { id: 'provide', label: 'Provide' },
  { id: 'pay', label: 'Pay' },
  { id: 'mcp', label: 'MCP' },
] as const;

export type SectionId = (typeof SECTIONS)[number]['id'];

/** The sections this deployment has: Pay needs an ENS parent name, Hire, Jobs and Provide need the marketplace. */
export function sectionsFor(config: Pick<PublicConfig, 'ensParent' | 'market'>) {
  return SECTIONS.filter((s) => (s.id === 'pay' ? !!config.ensParent : ['hire', 'jobs', 'provide'].includes(s.id) ? !!config.market : true));
}

/** The section the address names: `?section=<id>`, or Hire for the market's `?hire=<Service id>` link. Overview by default. */
export function currentSection(config: Pick<PublicConfig, 'ensParent' | 'market'>, params: URLSearchParams): SectionId {
  const wanted = params.get('section') ?? (params.get('hire') ? 'hire' : null);
  return sectionsFor(config).find((s) => s.id === wanted)?.id ?? 'overview';
}

export const sectionHref = (id: SectionId) => `/app?section=${id}`;
