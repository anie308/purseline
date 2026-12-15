/** `reversed` means the money left and then came back. Not every provider reports it. */
export type PayoutStatus = 'processing' | 'success' | 'failed' | 'reversed';

export interface PayoutRequest {
  /** Our unique reference. Must be stored before the payout is sent. */
  reference: string;
  /** Minor units, such as kobo. */
  amount: bigint;
  currency: string;
  bankCode: string;
  accountNumber: string;
  /** The account holder's name, as the provider gave it. */
  accountName: string;
  narration: string;
  customer: { name: string; email: string };
}

export type PayoutResult =
  /** `note` is anything the owner should know, such as a payout that needs a step on the provider's own site. */
  | { kind: 'accepted'; status: PayoutStatus; note?: string }
  /** Only for errors the provider documents as happening before the payout exists. */
  | { kind: 'rejected'; message: string }
  /** The payout may or may not exist. Never treat this as a failure. */
  | { kind: 'unknown'; message: string };

export type PayoutLookup =
  | { kind: 'found'; status: PayoutStatus; amount: bigint; currency: string }
  | { kind: 'not_found' }
  | { kind: 'unknown'; message: string };

export interface PayoutEvent {
  reference: string;
  status: Exclude<PayoutStatus, 'processing'>;
  amount: bigint;
  currency: string;
}

/** Test moves pretend money. Live moves real money. */
export type Mode = 'test' | 'live';

/** A company that sends the money. Limits, approvals and records never depend on which one it is. */
export interface PaymentProvider {
  /** Stored with every payee and payment, and used in the webhook address. Never change it. */
  readonly id: string;
  /** For people to read. */
  readonly name: string;
  readonly mode: Mode;
  /** The request header that carries the webhook signature, in lower case. */
  readonly signatureHeader: string;
  /**
   * False when the signature does not cover the reference, status and amount, so they could have been changed. A webhook is
   * then only a reason to look the payout up, and nothing in it is believed.
   */
  readonly signsWebhooks: boolean;
  payout(request: PayoutRequest): Promise<PayoutResult>;
  getPayout(reference: string): Promise<PayoutLookup>;
  /** The account holder's name, or null if the account cannot be resolved. */
  resolveAccount(bankCode: string, accountNumber: string, currency: string): Promise<string | null>;
  availableBalance(currency: string): Promise<bigint>;
  /** `header` reads any other header the signature depends on, such as a timestamp. */
  verifyWebhook(rawBody: string, signature: string | undefined, header?: (name: string) => string | undefined): boolean;
  /** null for events that are not about payouts. Call only after verifyWebhook. */
  parseWebhook(rawBody: string): PayoutEvent | null;
}
