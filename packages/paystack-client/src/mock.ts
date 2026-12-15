import type { PayoutEvent } from '@agent-wallet/provider';
import { MockProvider } from '@agent-wallet/provider/mock';
import { parseTransferEvent, SIGNATURE_HEADER, signBody, verifySignature } from './webhook';

/** Every test transfer succeeds, as Paystack documents. 011/9999999999 is our own made-up invalid account. */
export class MockPaystack extends MockProvider {
  readonly id = 'paystack';
  readonly name = 'Paystack';
  readonly signatureHeader = SIGNATURE_HEADER;
  readonly #secretKey = 'sk_test_mock';

  protected accountExists(bankCode: string, accountNumber: string): boolean {
    return !(bankCode === '011' && accountNumber === '9999999999');
  }

  protected signedWebhook({ reference, status, amount, currency }: PayoutEvent) {
    const rawBody = JSON.stringify({
      event: `transfer.${status}`,
      data: { amount: Number(amount), currency, domain: 'test', reference, source: 'balance', status },
    });
    return { rawBody, signature: signBody(rawBody, this.#secretKey) };
  }

  verifyWebhook(rawBody: string, signature: string | undefined): boolean {
    return verifySignature(rawBody, signature, this.#secretKey);
  }

  parseWebhook(rawBody: string): PayoutEvent | null {
    return parseTransferEvent(rawBody);
  }
}
