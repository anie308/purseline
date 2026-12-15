/** Creates the business that owns the wallet, and prints its token once. Adds no agents, payees or limits. */
import { z } from 'zod';
import { loadConfig } from '../src/config';
import { createDataSource } from '../src/db';
import { claimMode } from '../src/mode';
import { OwnerService } from '../src/owner/owner';

const live = process.argv.includes('--live');
const [name, email] = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
if (!name?.trim() || !z.email().safeParse(email).success) {
  console.error('Give the business name and email, like: pnpm owner:live "Your Business" you@example.com');
  process.exit(1);
}
const config = loadConfig(process.env, live);
const db = await createDataSource(config.DATABASE_URL).initialize();
try {
  await db.runMigrations();
  await claimMode(db, config.providers.mode);
  const { token } = await new OwnerService(db, config.providers).createOwner(name.trim(), email!);
  console.log(`Owner token (${config.providers.mode} mode): ${token}\n\nSave it now. It is not shown again.`);
} finally {
  await db.destroy();
}
