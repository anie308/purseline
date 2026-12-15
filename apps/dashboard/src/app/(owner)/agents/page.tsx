import type { Metadata } from 'next';
import Link from 'next/link';
import { api, type Agent } from '@/lib/api';
import { NewAgent } from '@/ui/client';
import { Budget, Empty, LimitTrack, Page, Status } from '@/ui/parts';

export const metadata: Metadata = { title: 'Agents' };

export default async function Agents() {
  const agents = await api<Agent[]>('/agents');
  return (
    <Page title="Agents" intro="Each agent has its own token and its own limits.">
      {agents.length === 0 ? <Empty>No agents yet.</Empty> : (
        <ul className="grid gap-4 lg:grid-cols-2">
          {agents.map((a) => (
            <li key={a.id} className="card hover:border-accent relative space-y-5 p-5 sm:p-6">
              <div className="flex items-center justify-between gap-3">
                <h2 className="min-w-0 truncate">
                  <Link href={`/agents/${a.id}`} className="after:absolute after:inset-0 after:rounded-2xl">{a.name}</Link>
                </h2>
                <Status value={a.status} />
              </div>
              {a.limits ? (
                <>
                  <LimitTrack limits={a.limits} />
                  <Budget label="Today" budget={a.limits.daily_budget} left={a.limits.daily_budget_left} currency={a.limits.currency} />
                </>
              ) : <p className="text-muted text-sm">No limits set, so every payment is denied.</p>}
            </li>
          ))}
        </ul>
      )}
      <section>
        <h2 className="mb-3">Add an agent</h2>
        <NewAgent />
      </section>
    </Page>
  );
}
