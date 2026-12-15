import { one, type Tx } from '../db';

/**
 * The accounts each posting [debits, credits].
 * late_settle: the provider reports success after we had already released the hold.
 * reverse: the money came back after it was paid, so it can be spent again.
 */
const POSTINGS = {
  reserve: ['reserved', 'budget'],
  settle: ['spent', 'reserved'],
  release: ['budget', 'reserved'],
  late_settle: ['spent', 'budget'],
  reverse: ['budget', 'spent'],
} as const;

export async function post(
  tx: Tx,
  now: Date,
  posting: keyof typeof POSTINGS,
  intent: { id: string; agentId: string; amount: bigint },
): Promise<void> {
  const [debit, credit] = POSTINGS[posting];
  await tx.query(
    `INSERT INTO ledger_entries (agent_id, intent_id, posting, account, debit, credit, created_at)
     VALUES ($1::uuid, $2::uuid, $3::text, $4::text, $6::bigint, 0, $7::timestamptz),
            ($1::uuid, $2::uuid, $3::text, $5::text, 0, $6::bigint, $7::timestamptz)`,
    [intent.agentId, intent.id, posting, debit, credit, intent.amount.toString(), now],
  );
}

export async function balances(tx: Tx, agentId: string): Promise<{ reserved: bigint; spent: bigint }> {
  const row = await one(
    tx,
    `SELECT coalesce(sum(debit - credit) FILTER (WHERE account = 'reserved'), 0) AS reserved,
            coalesce(sum(debit - credit) FILTER (WHERE account = 'spent'), 0) AS spent
     FROM ledger_entries WHERE agent_id = $1`,
    [agentId],
  );
  return { reserved: BigInt(row!.reserved), spent: BigInt(row!.spent) };
}
