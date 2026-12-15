import { loadConfig } from './config';
import { createDataSource } from './db';
import { createApp } from './http/app';
import { claimMode } from './mode';
import { OwnerService } from './owner/owner';
import { PaymentsService } from './payments/payments';

const config = loadConfig(process.env, process.argv.includes('--live'));
const db = await createDataSource(config.DATABASE_URL).initialize();
await db.runMigrations();
await claimMode(db, config.kora.mode);

const payments = new PaymentsService({
  db,
  kora: config.kora,
  webhookSecret: config.webhookSecret,
  notifyOwner: async (notice) => {
    if (config.APPROVAL_LINKS === 'console') {
      console.log(`Approval needed. Open ${config.PUBLIC_URL}/a/${notice.token}`);
    } else {
      console.log(`Approval ${notice.approvalId} is waiting for the owner.`);
    }
  },
});
const app = await createApp(new OwnerService(db, config.kora), payments);
await app.listen(config.PORT, '127.0.0.1');
console.log(`AskOga API on http://localhost:${config.PORT} (Kora: ${config.KORA_MODE})`);
if (config.kora.mode === 'live') {
  console.log('LIVE MODE. Approved payments move real money.');
  // Reads the balance and changes nothing. A wrong key shows up now, not on the first payment.
  await config.kora.availableBalance('NGN').catch((error: unknown) =>
    console.error('Kora did not accept a balance check, so payments may fail:', error instanceof Error ? error.message : error),
  );
}

// One run at a time: the next starts only after the last has finished.
let timer: NodeJS.Timeout;
let running: Promise<void> = Promise.resolve();
const schedule = () => {
  timer = setTimeout(() => {
    running = payments
      .reconcile()
      .catch((error) => console.error('Reconcile failed:', error))
      .then(schedule);
  }, config.RECONCILE_SECONDS * 1000);
};
schedule();

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  await app.close();
  await running;
  clearTimeout(timer);
  await db.destroy();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
