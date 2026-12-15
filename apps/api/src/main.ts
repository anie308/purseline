import { loadConfig } from './config';
import { createDataSource } from './db';
import { createApp } from './http/app';
import { claimMode } from './mode';
import { OwnerService } from './owner/owner';
import { PaymentsService } from './payments/payments';

const config = loadConfig(process.env, process.argv.includes('--live'));
const db = await createDataSource(config.DATABASE_URL).initialize();
await db.runMigrations();
await claimMode(db, config.providers.mode);

const payments = new PaymentsService({
  db,
  providers: config.providers,
  notifyOwner: async (notice) => {
    if (config.APPROVAL_LINKS === 'console') {
      console.log(`Approval needed. Open ${config.PUBLIC_URL}/a/${notice.token}`);
    } else {
      console.log(`Approval ${notice.approvalId} is waiting for the owner.`);
    }
  },
});
const app = await createApp(new OwnerService(db, config.providers), payments);
await app.listen(config.PORT, '127.0.0.1');
const { KORA_MODE, PAYSTACK_MODE, FLUTTERWAVE_MODE, NOMBA_MODE } = config;
console.log(
  `Purseline API on http://localhost:${config.PORT} `
  + `(Kora: ${KORA_MODE}, Paystack: ${PAYSTACK_MODE}, Flutterwave: ${FLUTTERWAVE_MODE}, Nomba: ${NOMBA_MODE})`,
);
if (config.providers.mode === 'live') {
  console.log('LIVE MODE. Approved payments move real money.');
  // Reads the balance and changes nothing. A wrong key shows up now, not on the first payment.
  for (const provider of config.providers.all) {
    await provider.availableBalance('NGN').catch((error: unknown) => {
      const why = error instanceof Error ? error.message : error;
      console.error(`${provider.name} did not accept a balance check, so payments may fail:`, why);
    });
  }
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
