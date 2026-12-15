import { toMajor, type PayoutEvent, type PayoutRequest } from '@agent-wallet/provider';
import { MockProvider } from '@agent-wallet/provider/mock';
import { parseTransferEvent, SIGNATURE_HEADER, signData, verifySignature } from './webhook';

/** Uses the sandbox's published test accounts: bank 035 fails, 011/9999999999 is invalid, anything else succeeds. */
export class MockKora extends MockProvider {
  readonly id = 'kora';
  readonly name = 'Kora';
  readonly signatureHeader = SIGNATURE_HEADER;
  readonly #secretKey = 'sk_test_mock';

  protected accountExists(bankCode: string, accountNumber: string): boolean {
    return !(bankCode === '011' && accountNumber === '9999999999');
  }

  protected override outcome(request: PayoutRequest): PayoutEvent['status'] {
    return request.bankCode === '035' ? 'failed' : 'success';
  }

  protected signedWebhook({ reference, status, amount, currency }: PayoutEvent) {
    const data = { fee: 15, amount: toMajor(amount), status, currency, reference };
    return {
      rawBody: JSON.stringify({ event: `transfer.${status}`, data }),
      signature: signData(data, this.#secretKey),
    };
  }

  verifyWebhook(rawBody: string, signature: string | undefined): boolean {
    return verifySignature(rawBody, signature, this.#secretKey);
  }

  parseWebhook(rawBody: string): PayoutEvent | null {
    return parseTransferEvent(rawBody);
  }
}
