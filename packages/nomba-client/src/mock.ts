import { toMajor, type PayoutEvent, type PayoutRequest, type PayoutResult } from '@agent-wallet/provider';
import { MockProvider } from '@agent-wallet/provider/mock';
import { cannotSend } from './client';
import { parseTransferEvent, sign, SIGNATURE_HEADER, verifySignature } from './webhook';

const KEY = 'mock-key';
const TIMESTAMP = '2026-01-01T00:00:00Z';

/** Nomba's published test accounts: 0000000202 is refunded, 0000000451 has too little money. 011/9999999999 is our own. */
export class MockNomba extends MockProvider {
  readonly id = 'nomba';
  readonly name = 'Nomba';
  readonly signatureHeader = SIGNATURE_HEADER;
  override readonly signsWebhooks = false;

  override async payout(request: PayoutRequest): Promise<PayoutResult> {
    const problem = cannotSend(request) ?? (request.accountNumber === '0000000451' ? 'Insufficient fund' : null);
    return problem ? { kind: 'rejected', message: problem } : super.payout(request);
  }

  protected accountExists(bankCode: string, accountNumber: string): boolean {
    return !(bankCode === '011' && accountNumber === '9999999999');
  }

  protected override outcome({ accountNumber }: PayoutRequest): PayoutEvent['status'] {
    return accountNumber === '0000000202' ? 'reversed' : 'success';
  }

  protected signedWebhook({ reference, status, amount }: PayoutEvent) {
    const rawBody = JSON.stringify({
      event_type: status === 'success' ? 'payout_success' : 'payout_refund',
      requestId: 'mock-request',
      data: {
        merchant: { userId: 'mock-user', walletId: 'mock-wallet' },
        transaction: {
          type: 'transfer', transactionId: `API-TRANSFER-${reference}`, merchantTxRef: reference, responseCode: '',
          transactionAmount: toMajor(amount), time: TIMESTAMP,
        },
      },
    });
    return { rawBody, signature: sign(rawBody, TIMESTAMP, KEY) };
  }

  verifyWebhook(rawBody: string, signature: string | undefined): boolean {
    return verifySignature(rawBody, signature, TIMESTAMP, KEY);
  }

  parseWebhook(rawBody: string): PayoutEvent | null {
    return parseTransferEvent(rawBody);
  }
}
