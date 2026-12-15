import { toMajor } from './money';
import { signData } from './webhook';
import type { KoraGateway, Mode, KoraStatus, PayoutLookup, PayoutRequest, PayoutResult } from './types';

/**
 * In-memory stand-in for Kora's sandbox, using its published test accounts:
 * bank 035 fails, 011/9999999999 is invalid, anything else succeeds.
 */
export class MockKora implements KoraGateway {
  mode: Mode = 'test';
  /** Payouts Kora accepted, by reference. Use this to prove nothing was paid twice. */
  readonly payouts = new Map<string, { request: PayoutRequest; status: KoraStatus }>();
  /** Every payout call, including refused ones. */
  payoutCalls = 0;
  /** Applies to the next payout call only. */
  nextPayout: 'normal' | 'timeout_after_accepting' | 'timeout_before_accepting' = 'normal';
  /** Finish payouts when their status is checked, so a local server works without webhooks. */
  autoSettle = false;
  balance = 1_000_000_000n;

  constructor(readonly secretKey = 'sk_test_mock') {}

  async payout(request: PayoutRequest): Promise<PayoutResult> {
    this.payoutCalls += 1;
    const mode = this.nextPayout;
    this.nextPayout = 'normal';
    if (mode === 'timeout_before_accepting') return { kind: 'unknown', message: 'TimeoutError' };
    if (this.payouts.has(request.reference)) {
      return { kind: 'unknown', message: 'Duplicate Transaction Reference. Please use a unique reference' };
    }
    if (request.bankCode === '011' && request.accountNumber === '9999999999') {
      return { kind: 'rejected', message: 'Invalid account.' };
    }
    this.payouts.set(request.reference, { request, status: 'processing' });
    if (mode === 'timeout_after_accepting') return { kind: 'unknown', message: 'TimeoutError' };
    return { kind: 'accepted', status: 'processing' };
  }

  async getPayout(reference: string): Promise<PayoutLookup> {
    const payout = this.payouts.get(reference);
    if (!payout) return { kind: 'not_found' };
    if (this.autoSettle && payout.status === 'processing') this.settle(reference);
    return { kind: 'found', status: payout.status, amount: payout.request.amount, currency: payout.request.currency };
  }

  async resolveAccount(bankCode: string, accountNumber: string): Promise<string | null> {
    return bankCode === '011' && accountNumber === '9999999999' ? null : 'TEST ACCOUNT';
  }

  async availableBalance(): Promise<bigint> {
    return this.balance;
  }

  /** Finishes a payout and returns the signed webhook Kora would send. */
  settle(reference: string): { rawBody: string; signature: string } {
    const payout = this.payouts.get(reference);
    if (!payout) throw new Error(`mock has no payout ${reference}`);
    payout.status = payout.request.bankCode === '035' ? 'failed' : 'success';
    const data = {
      fee: 15,
      amount: toMajor(payout.request.amount),
      status: payout.status,
      currency: payout.request.currency,
      reference,
    };
    return {
      rawBody: JSON.stringify({ event: `transfer.${payout.status}`, data }),
      signature: signData(data, this.secretKey),
    };
  }
}
