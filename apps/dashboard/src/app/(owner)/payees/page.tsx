import type { Metadata } from 'next';
import { addPayee, allowPayee, decidePayee, setPayeeProvider } from '@/lib/actions';
import { api, type Payee, type PayeeRequest, type Provider } from '@/lib/api';
import { ActionForm, Decisions } from '@/ui/client';
import { Empty, Page, TableCard } from '@/ui/parts';

export const metadata: Metadata = { title: 'Payees' };

export default async function Payees() {
  const [payees, requests, providers] = await Promise.all([
    api<Payee[]>('/payees'), api<PayeeRequest[]>('/payee-requests'), api<Provider[]>('/providers'),
  ]);
  const choice = providers.length > 1;
  const nameOf = (id: string) => providers.find((p) => p.id === id)?.name;
  return (
    <Page title="Payees" intro="Agents can only pay accounts you allow here. They can suggest one, but only you can say yes.">
      <section aria-label="Suggested by your agents">
        <Decisions
          action={decidePayee} yes={['accept', 'Allow']} no={['refuse', 'Refuse']}
          items={requests.map((r) => ({
            id: r.id,
            label: `payments to ${r.name}`,
            card: (
              <div className="space-y-3">
                <p className="text-sm font-semibold">{r.agent} wants to pay a new account</p>
                <p className="text-2xl font-semibold tracking-tight break-words">{r.name}</p>
                <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_minmax(0,1fr)] [&_dd]:mb-2 sm:[&_dd]:mb-0">
                  <dt>Account name{nameOf(r.provider) ? ` from ${nameOf(r.provider)}` : ''}</dt><dd className="font-semibold">{r.verified_name}</dd>
                  <dt>Account</dt><dd className="font-semibold tabular-nums">{r.bank_code} · {r.account_number}</dd>
                  <dt>The agent's reason</dt><dd className="font-semibold break-words">{r.reason}</dd>
                </dl>
                <p className="max-w-prose text-sm">
                  {r.name_in_use
                    ? `You already have a payee called ${r.name} at a different account. Fake "new bank details" messages look like this. Call them on a number you already know first.`
                    : 'Check that you know this business and the account name matches.'}
                </p>
              </div>
            ),
          }))}
        />
      </section>
      {payees.length === 0 ? <Empty>No payees yet.</Empty> : (
        <TableCard label="Payees">
          <thead><tr><th>Payee</th><th>Account name</th><th>Account</th><th>Paid through</th><th>Agents can pay</th></tr></thead>
          <tbody>
            {payees.map((p) => (
              <tr key={p.id} className="*:align-middle">
                <td className="font-medium">{p.name}</td>
                <td>{p.verified_name ?? <span className="text-bad">Not found</span>}</td>
                <td className="whitespace-nowrap tabular-nums">{p.bank_code} · {p.account_number}</td>
                <td>
                  {nameOf(p.provider) ?? <span className="text-bad">{p.provider}, not set up</span>}
                  {providers.filter((other) => other.id !== p.provider).map((other) => (
                    <ActionForm key={other.id} action={setPayeeProvider}>
                      <input type="hidden" name="id" value={p.id} />
                      <button className="min-h-8 text-sm underline underline-offset-4" name="provider" value={other.id} aria-label={`Pay ${p.name} through ${other.name} instead`}>
                        Use {other.name}
                      </button>
                    </ActionForm>
                  ))}
                </td>
                <td>
                  {p.verified_name ? (
                    <ActionForm action={allowPayee} className="flex items-center gap-3">
                      <input type="hidden" name="id" value={p.id} />
                      <span className="w-7">{p.allowlisted ? 'Yes' : 'No'}</span>
                      <button
                        className={`btn ${p.allowlisted ? 'btn-plain' : 'btn-main'}`} name="allowlisted" value={String(!p.allowlisted)}
                        aria-label={`${p.allowlisted ? 'Stop' : 'Allow'} payments to ${p.name}`}
                      >
                        {p.allowlisted ? 'Stop' : 'Allow'}
                      </button>
                    </ActionForm>
                  ) : 'No'}
                </td>
              </tr>
            ))}
          </tbody>
        </TableCard>
      )}
      <section>
        <h2 className="mb-3">Add a payee</h2>
        <ActionForm action={addPayee} reset className={`card grid gap-4 p-5 sm:p-6 ${choice ? 'sm:grid-cols-2' : 'sm:grid-cols-3'}`}>
          <label className="text-sm font-medium">
            Name
            <input className="field mt-1.5" name="name" required maxLength={100} autoComplete="off" />
          </label>
          <label className="text-sm font-medium">
            Bank code
            <input className="field mt-1.5" name="bank_code" required pattern="[0-9A-Za-z]{2,12}" placeholder="033" autoComplete="off" />
          </label>
          <label className="text-sm font-medium">
            Account number
            <input className="field mt-1.5" name="account_number" required pattern="[0-9A-Za-z]{6,34}" inputMode="numeric" autoComplete="off" />
          </label>
          {choice && (
            <label className="text-sm font-medium">
              Pay through
              <select className="field mt-1.5" name="provider" defaultValue={providers[0]!.id}>
                {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          )}
          <div className="col-span-full"><button className="btn btn-main">Check and add</button></div>
        </ActionForm>
      </section>
    </Page>
  );
}
