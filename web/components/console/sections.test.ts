import { describe, expect, it } from 'vitest';
import type { PublicConfig } from '@/lib/shared/config';
import { SECTIONS, currentSection, sectionHref, sectionsFor } from './sections';

const market = { market: { registry: '0x1', escrow: '0x2', committee: null } } as unknown as Pick<PublicConfig, 'market'>;
const bare = { market: null } as Pick<PublicConfig, 'market'>;
const at = (config: Pick<PublicConfig, 'market'>, query: string) => currentSection(config, new URLSearchParams(query));

describe('dashboard sections', () => {
  it('lists Overview, Hire, Activity, Offer services, Agent wallets and MCP in order', () => {
    expect(SECTIONS.map((s) => s.label)).toEqual(['Overview', 'Hire', 'Activity', 'Offer services', 'Agent wallets', 'MCP']);
  });

  it('drops Hire and Offer services where there is no marketplace', () => {
    expect(sectionsFor(bare).map((s) => s.id)).toEqual(['overview', 'activity', 'wallets', 'mcp']);
    expect(sectionsFor(market)).toHaveLength(6);
  });

  it('opens the section named in ?section=', () => {
    for (const s of SECTIONS) expect(at(market, `section=${s.id}`)).toBe(s.id);
    expect(sectionHref('offer')).toBe('/app?section=offer');
    expect(sectionHref('activity', { job: '21' })).toBe('/app?section=activity&job=21');
  });

  it('opens Hire for ?hire= and Overview by default', () => {
    expect(at(market, 'hire=7')).toBe('hire');
    expect(at(market, '')).toBe('overview');
    expect(at(market, 'section=nope')).toBe('overview');
  });

  it('sends the older section ids to their successors', () => {
    expect(at(market, 'section=jobs')).toBe('activity');
    expect(at(market, 'section=provide')).toBe('offer');
    expect(at(market, 'section=agents')).toBe('wallets');
    expect(at(market, 'section=treasury')).toBe('overview');
    expect(at(market, 'section=pay')).toBe('overview');
  });

  it('lands on Overview when the successor is not in this deployment', () => {
    expect(at(bare, 'section=provide')).toBe('overview');
    expect(at(bare, 'section=jobs')).toBe('activity');
  });
});
