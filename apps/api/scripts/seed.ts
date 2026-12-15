/** Creates a made-up business with one agent and two suppliers, and prints their tokens once. */
import { loadConfig } from '../src/config';
import { createDataSource } from '../src/db';
import { claimMode } from '../src/mode';
import { OwnerService } from '../src/owner/owner';

const naira = (n: number) => BigInt(n) * 100n;
const config = loadConfig(process.env); // test only: refuses live mode
const db = await createDataSource(config.DATABASE_URL).initialize();
try {
  await db.runMigrations();
  await claimMode(db, config.kora.mode);
  const owners = new OwnerService(db, config.kora);
  const owner = await owners.createOwner('Made-up Office Supplies', 'owner@example.com');
  const agent = await owners.createAgent(owner.id, 'procurement');
  await owners.setPolicy(owner.id, agent.id, {
    currency: 'NGN',
    perTxnCap: naira(1_000_000),
    approvalThreshold: naira(500_000),
    dailyBudget: naira(5_000_000), // enough to run the demo four times a day
    monthlyBudget: naira(50_000_000),
    maxTxnsPerHour: 20,
  });
  // Kora's published test accounts that simulate a successful payout.
  for (const [name, bankCode] of [['Example Furniture', '033'], ['Example Supplies', '044']] as const) {
    const payee = await owners.addPayee(owner.id, { name, bankCode, accountNumber: '0000000000', currency: 'NGN' });
    if (payee.verifiedName) await owners.allowPayee(owner.id, payee.id);
    else console.warn(`${name}: Kora could not verify this account, so the agent cannot pay it.`);
  }
  console.log(`Owner token: ${owner.token}\nAgent token: ${agent.token}\n\nSave these now. They are not shown again.`);
} finally {
  await db.destroy();
}
