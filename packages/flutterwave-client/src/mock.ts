import { toMajor, type PayoutEvent, type PayoutRequest, type PayoutResult } from '@agent-wallet/provider';
import { MockProvider } from '@agent-wallet/provider/mock';
import { cannotSend } from './client';
import { HASH_HEADER, parseTransferEvent, TEST_ENDING, verifyHash } from './webhook';

/** Every test transfer succeeds. 011/9999999999 is our own made-up invalid account. */
export class MockFlutterwave extends MockProvider {
  readonly id = 'flutterwave';
  readonly name = 'Flutterwave';
  readonly signatureHeader = HASH_HEADER;
  override readonly signsWebhooks = false;
  readonly #hash = 'mock-hash';

  override async payout(request: PayoutRequest): Promise<PayoutResult> {
    const problem = cannotSend(request);
    return problem ? { kind: 'rejected', message: problem } : super.payout(request);
  }

  protected accountExists(bankCode: string, accountNumber: string): boolean {
    return !(bankCode === '011' && accountNumber === '9999999999');
  }

  protected signedWebhook({ reference, status, amount, currency }: PayoutEvent) {
    const rawBody = JSON.stringify({
      event: 'transfer.completed',
      'event.type': 'Transfer',
      data: {
        amount: toMajor(amount), currency, reference: reference + TEST_ENDING,
        status: status === 'success' ? 'SUCCESSFUL' : 'FAILED',
      },
    });
    return { rawBody, signature: this.#hash };
  }

  verifyWebhook(_rawBody: string, hash: string | undefined): boolean {
    return verifyHash(hash, this.#hash);
  }

  parseWebhook(rawBody: string): PayoutEvent | null {
    return parseTransferEvent(rawBody);
  }
}
