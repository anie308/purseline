// Public source for every Kora detail here: docs/SOURCES.md

export type KoraStatus = 'processing' | 'success' | 'failed';

export interface PayoutRequest {
  /** Our unique reference. Must be stored before the payout is sent. */
  reference: string;
  amount: bigint;
  currency: string;
  bankCode: string;
  accountNumber: string;
  narration: string;
  customer: { name: string; email: string };
}

export type PayoutResult =
  | { kind: 'accepted'; status: KoraStatus }
  /** Kora documents this error as happening before the payout exists. */
  | { kind: 'rejected'; message: string }
  /** The payout may or may not exist. Never treat this as a failure. */
  | { kind: 'unknown'; message: string };

export type PayoutLookup =
  | { kind: 'found'; status: KoraStatus; amount: bigint; currency: string }
  | { kind: 'not_found' }
  | { kind: 'unknown'; message: string };

/** Test moves pretend money. Live moves real money. */
export type Mode = 'test' | 'live';

export interface KoraGateway {
  readonly mode: Mode;
  payout(request: PayoutRequest): Promise<PayoutResult>;
  getPayout(reference: string): Promise<PayoutLookup>;
  /** The account holder's name, or null if the account cannot be resolved. */
  resolveAccount(bankCode: string, accountNumber: string, currency: string): Promise<string | null>;
  availableBalance(currency: string): Promise<bigint>;
}
