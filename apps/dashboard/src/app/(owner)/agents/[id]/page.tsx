import type { Metadata } from 'next';
import { setAgentStatus, setPolicy } from '@/lib/actions';
import { api, type Agent, type Payment } from '@/lib/api';
import { money } from '@/lib/format';
import { ActionForm, ConfirmButton } from '@/ui/client';
import { Budget, Empty, LimitTrack, Page, PaymentsTable, Status } from '@/ui/parts';

export const metadata: Metadata = { title: 'Agent' };

export default async function AgentPage({ params }: { params: Promise<{ id: string }> }) {
  const id = encodeURIComponent((await params).id);
  const [agent, payments] = await Promise.all([
    api<Agent>(`/agents/${id}`), api<Payment[]>(`/intents?agent_id=${id}`),
  ]);
  const l = agent.limits;
  const show = (amount?: string) => (amount ? money(amount, 'NGN').replace('₦', '') : '');
  const fields = [
    ['approval_threshold', 'Ask me above', 'Bigger payments wait for your approval.', show(l?.needs_approval_above)],
    ['per_payment_cap', 'Never pay more than', 'Denied, even if you would approve it.', show(l?.max_per_payment)],
    ['daily_budget', 'Daily budget', 'Resets at midnight, Lagos time.', show(l?.daily_budget)],
    ['monthly_budget', 'Monthly budget', 'Resets on the 1st.', show(l?.monthly_budget)],
  ] as const;
  return (
    <Page title={agent.name} aside={<Status value={agent.status} />}>
      <section className="card space-y-6 p-5 sm:p-6">
        {l ? (
          <>
            <LimitTrack limits={l} />
            <div className="border-line grid gap-6 border-t pt-6 md:grid-cols-2">
              <Budget label="Today" budget={l.daily_budget} left={l.daily_budget_left} currency={l.currency} />
              <Budget label="This month" budget={l.monthly_budget} left={l.monthly_budget_left} currency={l.currency} />
            </div>
          </>
        ) : (
          <p className="text-sm">This agent has no limits yet, so every payment is denied.</p>
        )}
        {agent.status !== 'revoked' && (
          <ActionForm action={setAgentStatus} className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="id" value={agent.id} />
            {agent.status === 'active'
              ? <button className="btn btn-plain" name="status" value="paused">Pause agent</button>
              : <button className="btn btn-main" name="status" value="active">Resume agent</button>}
            <ConfirmButton label="Revoke agent" confirm="Revoke for good" name="status" value="revoked" />
          </ActionForm>
        )}
      </section>

      {agent.status !== 'revoked' && (
        <section>
          <h2>Limits</h2>
          <ActionForm action={setPolicy} className="card mt-3 grid gap-5 p-5 sm:grid-cols-2 sm:p-6">
            <input type="hidden" name="id" value={agent.id} />
            {fields.map(([name, label, hint, value]) => (
              <label key={name} className="text-sm font-medium">
                {label} (₦)
                <input className="field mt-1.5 tabular-nums" name={name} defaultValue={value} inputMode="decimal" required autoComplete="off" />
                <span className="text-muted mt-1 block text-xs font-normal">{hint}</span>
              </label>
            ))}
            <label className="text-sm font-medium">
              Payment requests per hour
              <input
                className="field mt-1.5 tabular-nums" name="max_payments_per_hour" type="number" min={0} max={10000}
                defaultValue={agent.max_payments_per_hour ?? 20} required
              />
              <span className="text-muted mt-1 block text-xs font-normal">Denied requests count too.</span>
            </label>
            <div className="col-span-full"><button className="btn btn-main">Save limits</button></div>
          </ActionForm>
        </section>
      )}

      <section>
        <h2 className="mb-3">Payments</h2>
        {payments.length === 0
          ? <Empty>This agent has not asked to pay anyone yet.</Empty>
          : <PaymentsTable payments={payments} />}
      </section>
    </Page>
  );
}
