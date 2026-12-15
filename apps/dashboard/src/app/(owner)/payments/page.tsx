import type { Metadata } from 'next';
import Link from 'next/link';
import { api, type Payment } from '@/lib/api';
import { AutoRefresh } from '@/ui/client';
import { Empty, Page, PaymentsTable } from '@/ui/parts';

export const metadata: Metadata = { title: 'Payments' };

const FILTERS = [['', 'All'], ['held', 'Waiting for you'], ['succeeded', 'Paid'], ['denied', 'Denied'], ['failed', 'Failed'], ['cancelled', 'Cancelled']] as const;

export default async function Payments({ searchParams }: { searchParams: Promise<{ status?: string | string[] }> }) {
  const asked = (await searchParams).status;
  const status = FILTERS.find(([value]) => value === asked)?.[0] ?? '';
  const payments = await api<Payment[]>(status ? `/intents?status=${status}` : '/intents');
  return (
    <Page title="Payments" intro="Everything your agents asked to pay, including what was denied. Newest 200.">
      <AutoRefresh seconds={5} />
      <div>
        <nav aria-label="Filter payments" className="mb-4 flex flex-wrap gap-2">
          {FILTERS.map(([value, label]) => (
            <Link
              key={value} href={value ? `/payments?status=${value}` : '/payments'} aria-current={value === status ? 'true' : undefined}
              className={`inline-flex min-h-10 items-center rounded-full border px-4 text-sm font-medium ${
                value === status ? 'bg-accent text-on-accent border-transparent' : 'border-line bg-card hover:bg-page'}`}
            >
              {label}
            </Link>
          ))}
        </nav>
        {payments.length === 0
          ? <Empty>{status ? 'No payments with this status.' : 'No payments yet.'}</Empty>
          : <PaymentsTable payments={payments} />}
      </div>
    </Page>
  );
}
