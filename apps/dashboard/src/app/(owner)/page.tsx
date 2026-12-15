import Link from 'next/link';
import { decide } from '@/lib/actions';
import { api, type Agent, type Approval, type Payment } from '@/lib/api';
import { fromKobo, minutesLeft, money, paidByDay, spendable } from '@/lib/format';
import { AutoRefresh, Decisions } from '@/ui/client';
import { PaidChart } from '@/ui/paid-chart';
import { Budget, Empty, Page, PaymentsTable, Status } from '@/ui/parts';

const naira = (kobo: bigint) => money(fromKobo(kobo), 'NGN');
const plural = (n: number) => (n === 1 ? '1 payment' : `${n} payments`);
const WEEK = 7 * 86_400_000;

export default async function Overview() {
  const [approvals, agents, payments] = await Promise.all([
    api<Approval[]>('/approvals'), api<Agent[]>('/agents'), api<Payment[]>('/intents'),
  ]);
  const live = agents.filter((a) => a.status !== 'revoked');
  const left = live.reduce((sum, a) => (a.status === 'active' && a.limits ? sum + spendable(a.limits) : sum), 0n);

  const days = paidByDay(payments);
  const most = days.reduce((max, d) => (d.total > max ? d.total : max), 1n);
  // The API returns the newest 200, so in a busy week the older days would look too low.
  const oldest = payments.at(-1);
  const partial = payments.length >= 200 && oldest && Date.parse(oldest.created_at) > Date.now() - WEEK;

  return (
    <Page title="Overview">
      <AutoRefresh seconds={5} />
      <section aria-label="Waiting for you">
        <Decisions
          action={decide} yes={['approve', 'Approve']} no={['deny', 'Deny']} empty="No payment is waiting for you."
          items={approvals.map((a) => ({
            id: a.id,
            label: `${money(a.amount, a.currency)} to ${a.payee}`,
            left: minutesLeft(a.expires_at),
            card: (
              <div className="grid gap-x-10 gap-y-4 sm:grid-cols-[auto_minmax(0,1fr)]">
                <div>
                  <p className="text-sm font-semibold">{a.agent} is asking to pay</p>
                  <p className="mt-1 text-4xl font-semibold tracking-tight sm:text-5xl">{money(a.amount, a.currency)}</p>
                </div>
                <div className="self-end text-sm">
                  <p className="text-base font-semibold">{a.payee}</p>
                  <p>Account name: {a.account_name}</p>
                  <p className="mt-1 break-words">For: {a.purpose}</p>
                </div>
              </div>
            ),
          }))}
        />
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card p-5 sm:p-6">
          <h2 className="text-base">Agents can still spend today</h2>
          <p className="mt-1 text-4xl font-semibold tracking-tight">{naira(left)}</p>
          <ul className="divide-line border-line mt-5 divide-y border-t">
            {live.length === 0 && (
              <li className="text-muted pt-4 text-sm">No agents yet. <Link className="text-accent underline" href="/agents">Create one</Link>.</li>
            )}
            {live.map((a) => (
              <li key={a.id} className="space-y-2.5 py-4 last:pb-0">
                <div className="flex items-center justify-between gap-3">
                  <Link href={`/agents/${a.id}`} className="truncate font-semibold hover:underline">{a.name}</Link>
                  <Status value={a.status} />
                </div>
                {a.limits
                  ? <Budget label="Today" budget={a.limits.daily_budget} left={a.limits.daily_budget_left} currency={a.limits.currency} />
                  : <p className="text-muted text-sm">No limits set, so every payment is denied.</p>}
              </li>
            ))}
          </ul>
        </section>

        <section className="card p-5 sm:p-6">
          <h2 className="text-base">Paid in the last 7 days</h2>
          <p className="mt-1 text-4xl font-semibold tracking-tight">{naira(days.reduce((sum, d) => sum + d.total, 0n))}</p>
          <PaidChart
            summary={`${plural(days.reduce((sum, d) => sum + d.count, 0))}${partial ? ', from the newest 200 requests only' : ''}`}
            columns={days.map((d) => ({
              name: d.name, full: d.full, amount: naira(d.total), payments: plural(d.count),
              height: Number((d.total * 1000n) / most) / 10,
            }))}
          />
        </section>
      </div>

      <section>
        <div className="mb-3 flex items-baseline justify-between">
          <h2>Latest payments</h2>
          {payments.length > 5 && <Link className="text-accent text-sm font-medium underline" href="/payments">See all</Link>}
        </div>
        {payments.length === 0
          ? <Empty>Payments your agents ask for will show here.</Empty>
          : <PaymentsTable payments={payments.slice(0, 5)} />}
      </section>
    </Page>
  );
}
