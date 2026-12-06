import type { PublicConfig } from '@/lib/shared/config';

export const SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'hire', label: 'Hire' },
  { id: 'activity', label: 'Activity' },
  { id: 'offer', label: 'Offer services' },
  { id: 'wallets', label: 'Agent wallets' },
  { id: 'mcp', label: 'MCP' },
] as const;

export type SectionId = (typeof SECTIONS)[number]['id'];

/** Section ids that earlier links and bookmarks use, and the section each one opens. */
const LEGACY: Record<string, SectionId> = { jobs: 'activity', provide: 'offer', agents: 'wallets', treasury: 'overview', pay: 'overview' };

/** The sections this deployment has: Hire and Offer services need the marketplace. */
export function sectionsFor(config: Pick<PublicConfig, 'market'>) {
  return SECTIONS.filter((s) => (s.id === 'hire' || s.id === 'offer' ? !!config.market : true));
}

/** The section the address names: `?section=<id>` (an older id opens its successor), or Hire for the market's `?hire=<Service id>` link. Overview by default. */
export function currentSection(config: Pick<PublicConfig, 'market'>, params: URLSearchParams): SectionId {
  const wanted = params.get('section') ?? (params.get('hire') ? 'hire' : null);
  const id = wanted === null ? null : (LEGACY[wanted] ?? wanted);
  return sectionsFor(config).find((s) => s.id === id)?.id ?? 'overview';
}

/** The link to a section, optionally with the extra parameters that open one of its flows (`job`, `pjob`, `topup`, `create`, `claim`, `new`, `focus`). */
export const sectionHref = (id: SectionId, params: Record<string, string> = {}) => `/app?${new URLSearchParams({ section: id, ...params })}`;
