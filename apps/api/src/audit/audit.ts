import { createHash } from 'node:crypto';
import { one, sql, type Tx } from '../db';

export type Actor = `agent:${string}` | `owner:${string}` | 'system';
const GENESIS = '0'.repeat(64);
const LOCK_ID = 7_310_001;

function hashEvent(
  prevHash: string, actor: string, action: string, agentId: string | null, payloadJson: string, createdAt: string,
): string {
  return createHash('sha256')
    .update(JSON.stringify([prevHash, actor, action, agentId, payloadJson, createdAt]))
    .digest('hex');
}

/**
 * Appends to the hash chain. Holds a global lock until commit, so take every
 * row lock the transaction needs BEFORE the first call, or it can deadlock.
 */
export async function audit(
  tx: Tx, now: Date, actor: Actor, action: string, agentId: string | null, payload: Record<string, unknown>,
): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock($1)', [LOCK_ID]);
  const last = await one(tx, 'SELECT id, hash FROM audit_events ORDER BY id DESC LIMIT 1');
  const id = String(BigInt(last?.id ?? 0) + 1n);
  const prevHash: string = last?.hash ?? GENESIS;
  const payloadJson = JSON.stringify(payload, (_key, v) => (typeof v === 'bigint' ? v.toString() : v));
  const createdAt = now.toISOString();
  const hash = hashEvent(prevHash, actor, action, agentId, payloadJson, createdAt);
  await tx.query(
    `INSERT INTO audit_events (id, actor, action, agent_id, payload_json, prev_hash, hash, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, actor, action, agentId, payloadJson, prevHash, hash, createdAt],
  );
}

/** Recomputes the whole chain. Returns the id of the first bad event, or null if it is intact. */
export async function findBrokenAuditEvent(tx: Tx): Promise<string | null> {
  let prevHash = GENESIS;
  let expectedId = 1n;
  for (const r of await sql(tx, 'SELECT * FROM audit_events ORDER BY id')) {
    const hash = hashEvent(prevHash, r.actor, r.action, r.agent_id, r.payload_json, r.created_at.toISOString());
    if (BigInt(r.id) !== expectedId || r.prev_hash !== prevHash || r.hash !== hash) return r.id;
    prevHash = hash;
    expectedId += 1n;
  }
  return null;
}
