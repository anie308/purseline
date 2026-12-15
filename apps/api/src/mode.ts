import type { Mode } from '@agent-wallet/kora-client';
import type { DataSource } from 'typeorm';
import { one } from './db';

/**
 * Marks a new database as test or live, for good. A database used in one mode refuses to open in the other, so test
 * payees, limits and tokens can never end up in front of real money.
 */
export async function claimMode(db: DataSource, mode: Mode): Promise<void> {
  await db.query('INSERT INTO wallet_mode (mode, claimed_at) VALUES ($1, now()) ON CONFLICT DO NOTHING', [mode]);
  const { mode: marked } = (await one(db.manager, 'SELECT mode FROM wallet_mode'))!;
  if (marked !== mode) {
    throw new Error(`This database is for ${marked} mode, but AskOga was started in ${mode} mode. Use a separate database.`);
  }
}
