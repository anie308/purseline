import type { Metadata } from 'next';
import { signIn } from '@/lib/actions';
import { walletMode } from '@/lib/api';
import { ActionForm } from '@/ui/client';
import { Logo } from '@/ui/logo';
import { ModeBar } from '@/ui/mode';

export const metadata: Metadata = { title: 'Sign in' };

const NOTICE = "Unofficial. Built on Kora's public API, not affiliated with or endorsed by Kora.";

export default async function Login() {
  const mode = await walletMode();
  return (
    <div className="flex min-h-dvh flex-col">
    <ModeBar mode={mode} />
    <main className="grid flex-1 grid-rows-[auto_1fr] md:grid-cols-2 md:grid-rows-1">
      <div className="bg-side flex flex-col justify-between gap-8 px-6 py-7 text-white md:p-12">
        <p className="flex items-center gap-2 text-2xl font-bold tracking-tight"><Logo className="size-11" /> AskOga</p>
        <p className="max-w-md text-3xl leading-tight font-semibold tracking-tight text-balance md:text-5xl">
          Your agent pays. For the big ones, it asks you.
        </p>
        <p className="text-side-ink hidden max-w-sm text-sm md:block">{NOTICE}</p>
      </div>
      <div className="flex flex-col px-6 py-10 md:justify-center md:p-12">
        <div className="mx-auto w-full max-w-sm">
          <h1>Sign in</h1>
          <p className="text-muted mt-1.5">Use the owner token that <code>{mode === 'live' ? 'pnpm owner:live' : 'pnpm seed'}</code> printed.</p>
          <ActionForm action={signIn} className="mt-7 grid gap-4">
            <label className="block text-sm font-medium">
              Owner token
              <input className="field mt-1.5" name="token" type="password" required placeholder="awo_…" autoComplete="current-password" />
            </label>
            <button className="btn btn-main min-h-11 w-full">Sign in</button>
          </ActionForm>
          <p className="text-muted mt-8 text-xs md:hidden">{NOTICE}</p>
        </div>
      </div>
    </main>
    </div>
  );
}
