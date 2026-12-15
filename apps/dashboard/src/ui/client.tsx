'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition, type ReactNode } from 'react';
import { createAgent, type Result } from '@/lib/actions';
import { Icon } from './icons';

type Action = (form: FormData) => Promise<Result>;

/** Keeps what was typed if the server refuses it, and cannot be sent twice at once. */
export function ActionForm({ action, children, className, reset = false }: {
  action: Action; children: ReactNode; className?: string; reset?: boolean;
}) {
  const [result, setResult] = useState<Result>({});
  const [pending, start] = useTransition();
  return (
    <form
      className={className}
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form, (event.nativeEvent as SubmitEvent).submitter);
        setResult({});
        start(async () => {
          const next = (await action(data)) ?? {};
          setResult(next);
          if (reset && !next.error) form.reset();
        });
      }}
    >
      <fieldset disabled={pending} className="contents">{children}</fieldset>
      <p role="status" className={`col-span-full text-sm empty:hidden ${result.error ? 'text-bad' : 'text-muted'}`}>
        {result.error ?? result.done}
      </p>
    </form>
  );
}

interface ApprovalItem {
  id: string;
  label: string;
  left?: string;
  card: ReactNode;
}

/**
 * Decisions waiting for the owner. A card stays in place once shown, even after it
 * is decided. If it vanished, the next Approve button would slide under the pointer
 * and a double-click could approve something else.
 */
export function Decisions({ items, action, yes, no, empty }: {
  items: ApprovalItem[];
  action: Action;
  /** The value sent, and the word on the button. */
  yes: [value: string, label: string];
  no: [value: string, label: string];
  empty?: string;
}) {
  const [shown, setShown] = useState(items);
  const [results, setResults] = useState<Record<string, Result>>({});
  const added = items.filter((item) => !shown.some((old) => old.id === item.id));
  if (added.length > 0) setShown([...shown, ...added]);

  return (
    <div className="space-y-3">
      {shown.length === 0 && empty && (
        <p className="card text-muted flex items-center gap-3 px-5 py-4 text-sm">
          <Icon name="check" className="text-accent size-5" /> {empty}
        </p>
      )}
      {shown.map((old) => {
        const current = items.find((item) => item.id === old.id);
        const { id, label, card } = current ?? old;
        const result = results[id];
        return (
          <article key={id} className={current ? 'bg-asks text-on-asks rounded-2xl p-5 sm:p-6' : 'card p-5 sm:p-6'}>
            <div className={current ? '' : 'opacity-60'}>{card}</div>
            <div className="mt-4 flex min-h-10 flex-wrap items-center gap-x-4 gap-y-2">
              {current && (
                <ActionForm
                  className="flex gap-2"
                  action={async (form) => {
                    const next = await action(form);
                    setResults((all) => ({ ...all, [id]: next }));
                    return {};
                  }}
                >
                  <input type="hidden" name="id" value={id} />
                  <button className="btn btn-navy min-w-28" name="decision" value={yes[0]} aria-label={`${yes[1]} ${label}`}>{yes[1]}</button>
                  <button className="btn btn-ink min-w-28" name="decision" value={no[0]} aria-label={`${no[1]} ${label}`}>{no[1]}</button>
                </ActionForm>
              )}
              {current?.left && <p className="text-sm">{current.left}</p>}
              <p role="status" className={`text-sm font-medium empty:hidden ${result?.error && !current ? 'text-bad' : ''}`}>
                {result ? (result.error ?? result.done) : !current && 'No longer waiting.'}
              </p>
            </div>
          </article>
        );
      })}
    </div>
  );
}

/** Asks once more before something that cannot be undone. */
export function ConfirmButton({ label, confirm, name, value }: {
  label: string; confirm: string; name: string; value: string;
}) {
  const [asking, setAsking] = useState(false);
  // Separate keys, so the first click can never land on the submit button that replaces this one.
  if (!asking) {
    return <button key="ask" type="button" className="btn btn-bad" onClick={() => setAsking(true)}>{label}</button>;
  }
  return (
    <span key="confirm" className="flex flex-wrap gap-2">
      <button type="button" autoFocus className="btn btn-plain" onClick={() => setAsking(false)}>Keep it</button>
      <button className="btn btn-bad" name={name} value={value}>{confirm}</button>
    </span>
  );
}

export function CopyButton({ text, label = 'Copy', className = 'btn-plain' }: {
  text: string; label?: string; className?: string;
}) {
  const [shown, setShown] = useState(label);
  // Browsers only offer the clipboard on https and localhost.
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setShown('Copied');
    } catch {
      setShown('Could not copy. Select the text instead.');
    }
    setTimeout(() => setShown(label), 2000);
  };
  return <button type="button" className={`btn ${className}`} onClick={copy}><span aria-live="polite">{shown}</span></button>;
}

export function NewAgent() {
  const [token, setToken] = useState<string>();
  if (token) {
    return (
      <div className="card border-accent p-5">
        <h2>Copy this agent's token now</h2>
        <p className="text-muted mt-1 max-w-prose text-sm">
          It is shown only once. Give it to the agent as <code>AGENT_WALLET_TOKEN</code>. The agent can't pay anyone
          until you set its limits.
        </p>
        <code className="bg-page mt-3 block rounded-md p-3 text-sm break-all">{token}</code>
        <div className="mt-3 flex flex-wrap gap-2">
          <CopyButton text={token} label="Copy token" className="btn-main" />
          <button className="btn btn-plain" onClick={() => setToken(undefined)}>I've saved it</button>
        </div>
      </div>
    );
  }
  return (
    <ActionForm
      className="card flex flex-wrap items-end gap-3 p-5"
      action={async (form) => {
        const result = await createAgent(form);
        setToken(result.token);
        return result;
      }}
    >
      <label className="min-w-52 flex-1 text-sm font-medium">
        New agent's name
        <input className="field mt-1.5" name="name" required maxLength={100} placeholder="Procurement" autoComplete="off" />
      </label>
      <button className="btn btn-main">Create agent</button>
    </ActionForm>
  );
}

/** Keeps approvals and payment statuses current while the page is visible. */
export function AutoRefresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') router.refresh();
    }, seconds * 1000);
    return () => clearInterval(timer);
  }, [router, seconds]);
  return null;
}
