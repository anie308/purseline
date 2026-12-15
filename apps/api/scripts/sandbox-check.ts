/**
 * Checks our assumptions about a provider's API against its real test mode. Sends one NGN 1,000 test payout.
 * `pnpm sandbox-check` checks Kora, and `pnpm sandbox-check paystack` or `flutterwave` checks the others.
 */
import { randomUUID } from 'node:crypto';
import { FlutterwaveClient } from '@agent-wallet/flutterwave-client';
import { KoraClient } from '@agent-wallet/kora-client';
import { PaystackClient } from '@agent-wallet/paystack-client';
import type { PaymentProvider } from '@agent-wallet/provider';

// Each provider's own published test accounts. Every client refuses a live key.
const CHECKS: Record<string, () => { provider: PaymentProvider; good: [string, string]; others: [string, string][] }> = {
  kora: () => ({
    provider: new KoraClient({ secretKey: process.env.KORA_SECRET_KEY ?? '' }),
    good: ['033', '0000000000'],
    others: [['044', '0000000000'], ['035', '0000000000'], ['011', '9999999999']],
  }),
  paystack: () => ({
    provider: new PaystackClient({ secretKey: process.env.PAYSTACK_SECRET_KEY ?? '' }),
    good: ['057', '1000000001'],
    others: [['011', '9999999999']],
  }),
  flutterwave: () => ({
    provider: new FlutterwaveClient({ secretKey: process.env.FLUTTERWAVE_SECRET_KEY ?? '' }),
    good: ['044', '0690000031'],
    others: [['011', '9999999999']],
  }),
};
const check = CHECKS[process.argv[2] ?? 'kora'];
if (!check) {
  console.error('Use "kora", "paystack" or "flutterwave".');
  process.exit(1);
}
const { provider, good, others } = check();
console.log(`Checking ${provider.name} in test mode.`);
const show = async (label: string, work: () => Promise<unknown>) => {
  const result = await work().catch((error: unknown) => `ERROR ${error instanceof Error ? error.message : error}`);
  console.log(`${label}:`, result);
  return result;
};

await show('Balance in kobo', () => provider.availableBalance('NGN'));
for (const [bank, account] of [good, ...others]) {
  await show(`Account name, ${bank} ${account}`, () => provider.resolveAccount(bank, account, 'NGN'));
}
await show('Status of a payout that does not exist', () => provider.getPayout(`aw-${randomUUID()}`));

const reference = `aw-${randomUUID()}`;
const request = {
  reference, amount: 100_000n, currency: 'NGN', bankCode: good[0], accountNumber: good[1],
  accountName: 'Example Furniture', narration: 'AskOga sandbox check', customer: { name: 'Example Furniture', email: 'owner@example.com' },
};
await show('Test payout', () => provider.payout(request));
await show('Same reference again (must not be accepted)', () => provider.payout(request));
// A Flutterwave test transfer takes at least a minute to finish.
for (let i = 0; i < 18; i++) {
  await new Promise((r) => setTimeout(r, 10_000));
  const lookup = (await show('Payout status', () => provider.getPayout(reference))) as { status?: string };
  if (lookup.status && lookup.status !== 'processing') break;
}
