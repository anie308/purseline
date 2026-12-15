import type { Metadata } from 'next';
import { api, type AuditRow } from '@/lib/api';
import { action, when } from '@/lib/format';
import { CopyButton } from '@/ui/client';
import { Icon } from '@/ui/icons';
import { Empty, Page, TableCard } from '@/ui/parts';

export const metadata: Metadata = { title: 'Audit log' };

const who = (row: AuditRow) =>
  row.actor.startsWith('owner:') ? 'You' : row.actor.startsWith('agent:') ? (row.agent ?? 'Agent') : 'System';

export default async function Audit() {
  const [rows, { intact }] = await Promise.all([
    api<AuditRow[]>('/audit'), api<{ intact: boolean }>('/audit/integrity'),
  ]);
  return (
    <Page title="Audit log" intro="Every request, decision and change. Newest 200.">
      <p className={`flex items-center gap-3 rounded-2xl px-5 py-4 font-medium ${intact ? 'bg-good-bg text-accent' : 'bg-bad-bg text-bad'}`}>
        <Icon name="shield" className="size-6" />
        {intact
          ? 'Checked just now: the chain of entries is intact.'
          : 'Warning: an entry was altered or removed. Do not rely on this log.'}
      </p>
      {rows.length === 0 ? <Empty>Nothing yet.</Empty> : (
        <TableCard label="Audit log">
          <thead><tr><th>What happened</th><th>Who</th><th>Agent</th><th>When</th><th>Details</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="font-medium">{action(r.action)}</td>
                <td>{who(r)}</td>
                <td>{r.agent ?? '–'}</td>
                <td className="text-muted whitespace-nowrap">{when(r.created_at)}</td>
                <td>
                  <details>
                    <summary className="cursor-pointer underline">Show</summary>
                    <pre className="bg-page mt-2 max-w-md overflow-x-auto rounded-md p-3 text-xs">{JSON.stringify(r.payload, null, 2)}</pre>
                    <div className="mt-2"><CopyButton text={JSON.stringify(r.payload, null, 2)} label="Copy details" /></div>
                  </details>
                </td>
              </tr>
            ))}
          </tbody>
        </TableCard>
      )}
    </Page>
  );
}
