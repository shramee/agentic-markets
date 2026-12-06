'use client';

import Link from 'next/link';
import { useMist } from '@/lib/client/MistProvider';
import { sectionHref, sectionsFor, type SectionId } from './sections';

/** Section links: a sidebar on wide screens, a scrollable tab bar on narrow ones. */
export function ConsoleNav({ current }: { current: SectionId }) {
  const { config } = useMist();
  return (
    <nav className="console-nav" aria-label="Dashboard sections">
      {sectionsFor(config).map((s) => (
        <Link key={s.id} href={sectionHref(s.id)} className={s.id === current ? 'active' : undefined} aria-current={s.id === current ? 'page' : undefined}>
          {s.label}
        </Link>
      ))}
    </nav>
  );
}
