import type {
  Mode, PaymentProvider, PayoutEvent, PayoutLookup, PayoutRequest, PayoutResult, PayoutStatus,
} from './types';

/** In-memory stand-in for a provider. Each provider's own mock adds its test accounts and its webhook format. */
export abstract class MockProvider implements PaymentProvider {
  abstract readonly id: string;
  abstract readonly name: string;
  abstract readonly signatureHeader: string;
  readonly signsWebhooks: boolean = true;
  mode: Mode = 'test';
  /** Payouts the provider accepted, by reference. Use this to prove nothing was paid twice. */
  readonly payouts = new Map<string, { request: PayoutRequest; status: PayoutStatus }>();
  /** Every payout call, including refused ones. */
  payoutCalls = 0;
  /** Applies to the next payout call only. */
  nextPayout: 'normal' | 'timeout_after_accepting' | 'timeout_before_accepting' = 'normal';
  /** Finish payouts when their status is checked, so a local server works without webhooks. */
  autoSettle = false;
  balance = 1_000_000_000n;

  protected abstract accountExists(bankCode: string, accountNumber: string): boolean;
  protected abstract signedWebhook(event: PayoutEvent): { rawBody: string; signature: string };
  abstract verifyWebhook(rawBody: string, signature: string | undefined): boolean;
  abstract parseWebhook(rawBody: string): PayoutEvent | null;

  protected outcome(_request: PayoutRequest): PayoutEvent['status'] {
    return 'success';
  }

  async payout(request: PayoutRequest): Promise<PayoutResult> {
    this.payoutCalls += 1;
    const next = this.nextPayout;
    this.nextPayout = 'normal';
    if (next === 'timeout_before_accepting') return { kind: 'unknown', message: 'TimeoutError' };
    if (this.payouts.has(request.reference)) return { kind: 'unknown', message: 'This reference was already used.' };
    if (!this.accountExists(request.bankCode, request.accountNumber)) {
      return { kind: 'rejected', message: 'Invalid account.' };
    }
    this.payouts.set(request.reference, { request, status: 'processing' });
    if (next === 'timeout_after_accepting') return { kind: 'unknown', message: 'TimeoutError' };
    return { kind: 'accepted', status: 'processing' };
  }

  async getPayout(reference: string): Promise<PayoutLookup> {
    const payout = this.payouts.get(reference);
    if (!payout) return { kind: 'not_found' };
    if (this.autoSettle && payout.status === 'processing') this.settle(reference);
    return { kind: 'found', status: payout.status, amount: payout.request.amount, currency: payout.request.currency };
  }

  async resolveAccount(bankCode: string, accountNumber: string): Promise<string | null> {
    return this.accountExists(bankCode, accountNumber) ? 'TEST ACCOUNT' : null;
  }

  async availableBalance(): Promise<bigint> {
    return this.balance;
  }

  /** Finishes a payout and returns the signed webhook the provider would send. */
  settle(reference: string, status?: PayoutEvent['status']): { rawBody: string; signature: string } {
    const payout = this.payouts.get(reference);
    if (!payout) throw new Error(`mock has no payout ${reference}`);
    const final = status ?? this.outcome(payout.request);
    payout.status = final;
    const { amount, currency } = payout.request;
    return this.signedWebhook({ reference, status: final, amount, currency });
  }
}
