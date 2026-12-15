import type { Metadata } from 'next';
import { api, type LedgerRow } from '@/lib/api';
import { money, posting, when } from '@/lib/format';
import { Empty, Page, TableCard } from '@/ui/parts';

export const metadata: Metadata = { title: 'Ledger' };

export default async function Ledger() {
  const rows = await api<LedgerRow[]>('/ledger');
  return (
    <Page title="Ledger" intro="Every movement of budget, as a matching debit and credit. Newest 200.">
      {rows.length === 0 ? <Empty>Nothing has moved yet.</Empty> : (
        <TableCard label="Ledger">
          <thead>
            <tr>
              <th>What happened</th><th className="num">Amount</th><th>Debit</th><th>Credit</th>
              <th>Payee</th><th>Agent</th><th>When</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="font-medium whitespace-nowrap">{posting(r.posting)}</td>
                <td className="num">{money(r.amount, r.currency)}</td>
                <td className="capitalize">{r.debit_account}</td>
                <td className="capitalize">{r.credit_account}</td>
                <td>{r.payee}</td>
                <td>{r.agent}</td>
                <td className="text-muted whitespace-nowrap">{when(r.created_at)}</td>
              </tr>
            ))}
          </tbody>
        </TableCard>
      )}
    </Page>
  );
}
