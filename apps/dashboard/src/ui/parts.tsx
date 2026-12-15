import type { ReactNode } from 'react';
import type { Limits, Payment } from '@/lib/api';
import { money, percentUsed, status, when } from '@/lib/format';

const TONES = {
  good: 'bg-good-bg text-accent',
  wait: 'bg-wait-bg text-wait',
  bad: 'bg-bad-bg text-bad',
  plain: 'bg-track text-ink',
};

export function Status({ value }: { value: string }) {
  const [label, tone] = status(value);
  return <span className={`inline-block rounded-full px-2.5 py-1 text-xs font-semibold whitespace-nowrap ${TONES[tone]}`}>{label}</span>;
}

export function Page({ title, intro, aside, children }: {
  title: string; intro?: string; aside?: ReactNode; children: ReactNode;
}) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="min-w-0 break-words">{title}</h1>{aside}
      </div>
      {intro && <p className="text-muted mt-1.5 max-w-prose">{intro}</p>}
      <div className="mt-7 space-y-10">{children}</div>
    </>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="card text-muted p-5 text-sm">{children}</p>;
}

export function TableCard({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="card overflow-x-auto" role="region" aria-label={label} tabIndex={0}>
      <table className="data">{children}</table>
    </div>
  );
}

export function Budget({ label, budget, left, currency }: {
  label: string; budget: string; left: string; currency: string;
}) {
  const used = percentUsed(budget, left);
  return (
    <div>
      <div className="flex flex-wrap justify-between gap-x-4 text-sm">
        <span className="text-muted">{label}</span>
        <span className="tabular-nums">
          <strong className="font-semibold">{money(left, currency)}</strong> left of {money(budget, currency)}
        </span>
      </div>
      <div
        className="bg-track mt-1.5 h-2 overflow-hidden rounded"
        role="meter" aria-label={`${label}, budget used`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used)}
      >
        <div className="bg-accent h-full rounded" style={{ width: `${used}%` }} />
      </div>
    </div>
  );
}

/** Which amounts go through, which ask the owner, and which are refused. Widths are to scale. */
export function LimitTrack({ limits }: { limits: Limits }) {
  const cap = Number(limits.max_per_payment);
  const asksAbove = Math.min(Number(limits.needs_approval_above), cap);
  const upToCap = `up to ${money(limits.max_per_payment, limits.currency)}`;
  // The last part has no end, so it gets a fixed fifth of the cap.
  const parts = [
    { size: asksAbove, color: 'bg-goes', label: 'Goes through', range: asksAbove < cap ? `up to ${money(limits.needs_approval_above, limits.currency)}` : upToCap },
    { size: cap - asksAbove, color: 'bg-asks', label: 'Asks you', range: upToCap },
    { size: cap / 5 || 1, color: 'bg-never', label: 'Never', range: `above ${money(limits.max_per_payment, limits.currency)}` },
  ].filter((part) => part.size > 0);
  return (
    <div>
      <div className="flex h-2.5 gap-0.5" aria-hidden="true">
        {parts.map((part) => <span key={part.label} className={`min-w-2 rounded-full ${part.color}`} style={{ flex: part.size }} />)}
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-1.5 text-sm">
        {parts.map((part) => (
          <li key={part.label} className="flex items-center gap-2">
            <span className={`size-2.5 rounded-full ${part.color}`} aria-hidden="true" />
            <span><span className="font-medium">{part.label}</span> <span className="text-muted">{part.range}</span></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Outcome({ payment }: { payment: Payment }) {
  return (
    <>
      <Status value={payment.status} />
      {payment.status === 'denied' && (
        <p className="text-muted mt-1.5 max-w-72 text-xs">{payment.decision_reasons.map((r) => r.message).join(' ')}</p>
      )}
    </>
  );
}

/** On a phone, the status moves under the payee and the date under the amount. */
export function PaymentsTable({ payments }: { payments: Payment[] }) {
  return (
    <TableCard label="Payments">
      <thead>
        <tr>
          <th>To</th><th className="num">Amount</th><th className="max-sm:hidden">Status</th>
          <th className="max-lg:hidden">Agent</th><th className="max-sm:hidden">When</th>
        </tr>
      </thead>
      <tbody>
        {payments.map((p) => (
          <tr key={p.id}>
            <td className="min-w-32">
              <p className="font-medium">{p.payee ?? <span className="break-all">Unknown: {p.requested_payee}</span>}</p>
              <p className="text-muted mt-0.5 max-w-80 break-words">{p.purpose}</p>
              <div className="mt-2 sm:hidden"><Outcome payment={p} /></div>
            </td>
            <td className="num">
              <p className="font-semibold">{money(p.amount, p.currency)}</p>
              <p className="text-muted mt-0.5 text-xs sm:hidden">{when(p.created_at)}</p>
            </td>
            <td className="max-sm:hidden"><Outcome payment={p} /></td>
            <td className="max-lg:hidden">{p.agent}</td>
            <td className="text-muted whitespace-nowrap max-sm:hidden">{when(p.created_at)}</td>
          </tr>
        ))}
      </tbody>
    </TableCard>
  );
}
