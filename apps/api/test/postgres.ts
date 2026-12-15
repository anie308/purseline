import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  interface ProvidedContext {
    databaseUrl: string;
  }
}

/** Uses TEST_DATABASE_URL (an empty database) if set. Otherwise starts a throwaway Postgres. */
export default async function setup(project: TestProject) {
  if (process.env.TEST_DATABASE_URL) {
    project.provide('databaseUrl', process.env.TEST_DATABASE_URL);
    return;
  }
  const bin = findPostgres();
  const dir = mkdtempSync(join(tmpdir(), 'agent-wallet-pg-'));
  const data = join(dir, 'data');
  execFileSync(join(bin, 'initdb'), ['-D', data, '-U', 'test', '-A', 'trust', '-E', 'UTF8', '--no-sync'], { stdio: 'ignore' });
  const port = await freePort();
  const server = spawn(join(bin, 'postgres'), ['-D', data, '-p', String(port), '-h', '127.0.0.1', '-c', 'fsync=off'], { stdio: 'ignore' });
  const stop = () => {
    try {
      execFileSync(join(bin, 'pg_ctl'), ['stop', '-D', data, '-m', 'immediate', '-w'], { stdio: 'ignore' });
    } catch {
      server.kill();
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  for (let attempt = 0; ; attempt++) {
    try {
      execFileSync(join(bin, 'pg_isready'), ['-h', '127.0.0.1', '-p', String(port)], { stdio: 'ignore' });
      break;
    } catch {
      if (attempt > 60) {
        stop();
        throw new Error('The test Postgres did not start.');
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  project.provide('databaseUrl', `postgres://test@127.0.0.1:${port}/postgres`);
  return stop;
}

function findPostgres(): string {
  if (process.env.PG_BIN) return process.env.PG_BIN;
  const parents = [join(process.env.PROGRAMFILES ?? 'C:\\Program Files', 'PostgreSQL'), '/usr/lib/postgresql'];
  for (const parent of parents) {
    if (!existsSync(parent)) continue;
    const newest = readdirSync(parent).sort((a, b) => Number(b) - Number(a))[0];
    if (newest) return join(parent, newest, 'bin');
  }
  throw new Error('Install Postgres, or set PG_BIN or TEST_DATABASE_URL.');
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}
