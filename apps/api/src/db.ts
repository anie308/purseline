import 'reflect-metadata';
import { DataSource, type EntityManager } from 'typeorm';
import { InitialSchema1765411200000 } from './migrations/1765411200000-initial-schema';
import { AgentRequests1765756800000 } from './migrations/1765756800000-agent-requests';
import { Providers1765843200000 } from './migrations/1765843200000-providers';

export type Tx = EntityManager;
export type Row = Record<string, any>;

export function createDataSource(url: string): DataSource {
  return new DataSource({
    type: 'postgres',
    url,
    migrations: [InitialSchema1765411200000, AgentRequests1765756800000, Providers1765843200000],
  });
}

/** Runs SQL and always returns rows (TypeORM wraps UPDATE and DELETE results as [rows, count]). */
export async function sql(tx: Tx, text: string, params: unknown[] = []): Promise<Row[]> {
  const result = await tx.query(text, params);
  return Array.isArray(result[0]) && typeof result[1] === 'number' ? result[0] : result;
}

export async function one(tx: Tx, text: string, params: unknown[] = []): Promise<Row | undefined> {
  return (await sql(tx, text, params))[0];
}
