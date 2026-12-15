/** Checks our assumptions about Kora's API against its real sandbox. Sends one NGN 1,000 test payout. */
import { randomUUID } from 'node:crypto';
import { KoraClient } from '@agent-wallet/kora-client';

const kora = new KoraClient({ secretKey: process.env.KORA_SECRET_KEY ?? '' });
const show = async (label: string, work: () => Promise<unknown>) => {
  const result = await work().catch((error: unknown) => `ERROR ${error instanceof Error ? error.message : error}`);
  console.log(`${label}:`, result);
  return result;
};

await show('Balance in kobo', () => kora.availableBalance('NGN'));
for (const bank of ['033', '044', '035']) {
  await show(`Account name, test bank ${bank}`, () => kora.resolveAccount(bank, '0000000000', 'NGN'));
}
await show('Account name, invalid test account', () => kora.resolveAccount('011', '9999999999', 'NGN'));
await show('Status of a payout that does not exist', () => kora.getPayout(`aw-${randomUUID()}`));

const reference = `aw-${randomUUID()}`;
const request = {
  reference, amount: 100_000n, currency: 'NGN', bankCode: '033', accountNumber: '0000000000',
  narration: 'AskOga sandbox check', customer: { name: 'Example Furniture', email: 'owner@example.com' },
};
await show('Test payout', () => kora.payout(request));
await show('Same reference again (must not be accepted)', () => kora.payout(request));
for (let i = 0; i < 6; i++) {
  await new Promise((r) => setTimeout(r, 5_000));
  const lookup = (await show('Payout status', () => kora.getPayout(reference))) as { status?: string };
  if (lookup.status === 'success' || lookup.status === 'failed') break;
}
