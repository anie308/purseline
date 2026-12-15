'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Icon, type IconName } from './icons';

const LINKS: [href: string, label: string, icon: IconName][] = [
  ['/', 'Overview', 'home'], ['/agents', 'Agents', 'agent'], ['/payees', 'Payees', 'bank'],
  ['/payments', 'Payments', 'send'], ['/ledger', 'Ledger', 'book'], ['/audit', 'Audit log', 'shield'],
];

/** `waiting` is how many decisions each page holds, by its address. */
export function Nav({ waiting }: { waiting: Record<string, number> }) {
  const path = usePathname();
  return (
    <nav aria-label="Main" className="relative flex gap-1 overflow-x-auto p-1 [scrollbar-width:none] md:flex-col md:overflow-visible md:p-0">
      {LINKS.map(([href, label, icon]) => {
        const count = waiting[href] ?? 0;
        const current = href === '/' ? path === '/' : path.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={current ? 'page' : undefined}
            className={`flex min-h-11 shrink-0 items-center gap-3 rounded-lg px-3 text-sm ${
              current ? 'bg-side-on font-semibold text-white' : 'text-side-ink hover:bg-side-on/60 hover:text-white'}`}
          >
            <Icon name={icon} className={`size-5 ${current ? 'text-asks' : ''}`} />
            {label}
            {count > 0 && (
              <span className="bg-asks text-on-asks ml-auto min-w-5 rounded-full px-1.5 text-center text-xs leading-5 font-bold">
                {count}<span className="sr-only"> waiting for you</span>
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
