'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Brand } from '@/components/Brand';

const LINKS = [
  { href: '/', label: 'Marketplace', on: (path: string) => path === '/' || path.startsWith('/market') },
  { href: '/about', label: 'About', on: (path: string) => path === '/about' },
  { href: '/committee', label: 'Committee', on: (path: string) => path === '/committee' },
];

/** The header of every public page: the marketplace, About, the Committee and the Dashboard. */
export function SiteHeader() {
  const path = usePathname();
  return (
    <header className="topbar">
      <div className="wrap">
        <Brand />
        <nav className="nav" aria-label="Site">
          {LINKS.map((l) => (
            <Link key={l.href} href={l.href} aria-current={l.on(path) ? 'page' : undefined}>
              {l.label}
            </Link>
          ))}
          <Link href="/app" className="btn sm">
            Dashboard
          </Link>
        </nav>
      </div>
    </header>
  );
}
