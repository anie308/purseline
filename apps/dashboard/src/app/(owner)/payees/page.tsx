import type { Metadata } from 'next';
import { addPayee, allowPayee } from '@/lib/actions';
import { api, type Payee } from '@/lib/api';
import { ActionForm } from '@/ui/client';
import { Empty, Page, TableCard } from '@/ui/parts';

export const metadata: Metadata = { title: 'Payees' };

export default async function Payees() {
  const payees = await api<Payee[]>('/payees');
  return (
    <Page title="Payees" intro="Agents can only pay accounts you allow here. They cannot add their own.">
      {payees.length === 0 ? <Empty>No payees yet.</Empty> : (
        <TableCard label="Payees">
          <thead><tr><th>Payee</th><th>Account name from Kora</th><th>Account</th><th>Agents can pay</th></tr></thead>
          <tbody>
            {payees.map((p) => (
              <tr key={p.id} className="*:align-middle">
                <td className="font-medium">{p.name}</td>
                <td>{p.verified_name ?? <span className="text-bad">Not found</span>}</td>
                <td className="whitespace-nowrap tabular-nums">{p.bank_code} · {p.account_number}</td>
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
        <ActionForm action={addPayee} reset className="card grid gap-4 p-5 sm:grid-cols-3 sm:p-6">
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
          <div className="col-span-full"><button className="btn btn-main">Check and add</button></div>
        </ActionForm>
      </section>
    </Page>
  );
}
