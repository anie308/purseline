import Link from 'next/link';
import type { ReactNode } from 'react';
import { signOut } from '@/lib/actions';
import { api, ApiError, walletMode } from '@/lib/api';
import { AutoRefresh } from '@/ui/client';
import { Icon } from '@/ui/icons';
import { Logo } from '@/ui/logo';
import { ModeBar } from '@/ui/mode';
import { Nav } from '@/ui/nav';

/** If the API is down, the page itself says so. The menu must still show. */
async function count(path: string): Promise<number> {
  try {
    return (await api<unknown[]>(path)).length;
  } catch (error) {
    if (error instanceof ApiError) return 0;
    throw error; // includes the redirect to /login
  }
}

export default async function OwnerLayout({ children }: { children: ReactNode }) {
  const [mode, approvals, payees] = await Promise.all([walletMode(), count('/approvals'), count('/payee-requests')]);
  return (
    <>
    <ModeBar mode={mode} />
    <div className="md:grid md:grid-cols-[15rem_minmax(0,1fr)]">
      <AutoRefresh seconds={20} />
      <header className="bg-side px-3 pt-3 pb-2 text-white md:sticky md:top-9 md:flex md:h-[calc(100dvh-2.25rem)] md:flex-col md:overflow-y-auto md:px-4 md:py-6">
        <div className="mb-2 flex items-center justify-between md:mb-8">
          <Link href="/" className="flex items-center gap-2 rounded-lg px-2 text-xl font-bold tracking-tight">
            <Logo /> AskOga
          </Link>
          <form action={signOut} className="md:hidden">
            <button className="text-side-ink grid size-11 place-items-center rounded-lg" aria-label="Sign out"><Icon name="exit" /></button>
          </form>
        </div>
        <Nav waiting={{ '/': approvals, '/payees': payees }} />
        <div className="text-side-ink mt-auto hidden pt-8 md:block">
          <form action={signOut}>
            <button className="hover:bg-side-on/60 flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-sm hover:text-white">
              <Icon name="exit" /> Sign out
            </button>
          </form>
          <p className="mt-3 px-3 text-xs">Unofficial. Not affiliated with any fintech.</p>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl min-w-0 px-4 py-7 sm:px-8 md:py-10 lg:px-12">
        {children}
        <p className="text-muted mt-10 text-xs md:hidden">Unofficial. Not affiliated with any fintech.</p>
      </main>
    </div>
    </>
  );
}
