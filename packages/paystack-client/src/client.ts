import type {
  PaymentProvider, PayoutEvent, PayoutLookup, PayoutRequest, PayoutResult, PayoutStatus,
} from '@agent-wallet/provider';
import { parseTransferEvent, SIGNATURE_HEADER, toKobo, verifySignature } from './webhook';

// Public source for every Paystack detail here: docs/SOURCES.md

const BASE_URL = 'https://api.paystack.co';

/** The wrong bank or account, as opposed to Paystack having a problem. */
const ACCOUNT_NOT_FOUND = /resolve account|account number is invalid|bank code is invalid/i;

/** Documented reasons Paystack refuses a transfer. A used reference is not one: that transfer may have been paid. */
const REFUSED = [
  'your balance is not enough to fulfil',
  'recipient specified is invalid',
  'you cannot initiate third party payouts as a starter business',
  "sorry, we can't make the transfer to this recipient",
];

interface Reply {
  httpStatus: number;
  ok: boolean;
  message: string;
  data: unknown;
}

export interface PaystackClientOptions {
  secretKey: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** Test mode only, until it has been proved against Paystack's own test mode. */
export class PaystackClient implements PaymentProvider {
  readonly id = 'paystack';
  readonly name = 'Paystack';
  readonly mode = 'test';
  readonly signatureHeader = SIGNATURE_HEADER;
  readonly signsWebhooks = true;
  readonly #secretKey: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;

  constructor(options: PaystackClientOptions) {
    if (!options.secretKey.startsWith('sk_test_')) throw new Error('The Paystack secret key must start with sk_test_');
    this.#secretKey = options.secretKey;
    this.#timeoutMs = options.timeoutMs ?? 30_000;
    this.#fetch = options.fetch ?? fetch;
  }

  async payout(request: PayoutRequest): Promise<PayoutResult> {
    if (request.currency !== 'NGN') return { kind: 'rejected', message: 'Only NGN payouts are supported with Paystack.' };
    // A transfer goes to a saved recipient. No money moves here, so any problem means the payout was never sent.
    let recipient: string;
    try {
      recipient = await this.#recipient(request);
    } catch (error) {
      return { kind: 'rejected', message: `Paystack could not save the recipient, so nothing was sent: ${describe(error)}` };
    }

    let reply: Reply;
    try {
      reply = await this.#call('POST', '/transfer', {
        source: 'balance',
        amount: toNumber(request.amount),
        currency: request.currency,
        recipient,
        reference: request.reference,
        reason: request.narration,
      });
    } catch (error) {
      return { kind: 'unknown', message: describe(error) };
    }
    if (reply.ok) {
      const raw = field(reply.data, 'status');
      return typeof raw === 'string' && raw
        ? { kind: 'accepted', ...readStatus(raw) }
        : { kind: 'unknown', message: 'unrecognised transfer status' };
    }
    const message = reply.message.toLowerCase();
    const refused =
      reply.httpStatus >= 400 && reply.httpStatus < 500 && REFUSED.some((known) => message.startsWith(known));
    return { kind: refused ? 'rejected' : 'unknown', message: reply.message };
  }

  async getPayout(reference: string): Promise<PayoutLookup> {
    try {
      const { ok, httpStatus, message, data } = await this.#call('GET', `/transfer/verify/${encodeURIComponent(reference)}`);
      if (ok) {
        const raw = field(data, 'status');
        if (typeof raw !== 'string' || field(data, 'reference') !== reference) {
          return { kind: 'unknown', message: 'unrecognised transfer' };
        }
        const { status } = readStatus(raw);
        return { kind: 'found', status, amount: toKobo(field(data, 'amount')), currency: String(field(data, 'currency')) };
      }
      const missing = httpStatus >= 400 && httpStatus < 500 && /^transfer not found/i.test(message);
      return missing ? { kind: 'not_found' } : { kind: 'unknown', message };
    } catch (error) {
      return { kind: 'unknown', message: describe(error) };
    }
  }

  async resolveAccount(bankCode: string, accountNumber: string): Promise<string | null> {
    const query = new URLSearchParams({ account_number: accountNumber, bank_code: bankCode });
    const reply = await this.#call('GET', `/bank/resolve?${query}`);
    const name = field(reply.data, 'account_name');
    if (reply.ok && typeof name === 'string' && name) return name;
    if (reply.httpStatus >= 400 && reply.httpStatus < 500 && ACCOUNT_NOT_FOUND.test(reply.message)) return null;
    throw new Error(`Paystack could not check the account: ${reply.message}`);
  }

  async availableBalance(currency: string): Promise<bigint> {
    const reply = await this.#call('GET', '/balance');
    const balances: unknown[] = Array.isArray(reply.data) ? reply.data : [];
    const found = balances.find((b) => field(b, 'currency') === currency);
    if (!reply.ok || !found) throw new Error(`Paystack returned no ${currency} balance: ${reply.message}`);
    return toKobo(field(found, 'balance'));
  }

  verifyWebhook(rawBody: string, signature: string | undefined): boolean {
    return verifySignature(rawBody, signature, this.#secretKey);
  }

  parseWebhook(rawBody: string): PayoutEvent | null {
    return parseTransferEvent(rawBody);
  }

  /** Sending the same account again returns the recipient Paystack already has. */
  async #recipient(request: PayoutRequest): Promise<string> {
    const reply = await this.#call('POST', '/transferrecipient', {
      type: 'nuban',
      name: request.accountName,
      account_number: request.accountNumber,
      bank_code: request.bankCode,
      currency: request.currency,
    });
    const code = field(reply.data, 'recipient_code');
    if (!reply.ok || typeof code !== 'string' || !code) throw new Error(reply.message);
    return code;
  }

  async #call(method: string, path: string, body?: unknown): Promise<Reply> {
    const response = await this.#fetch(BASE_URL + path, {
      method,
      headers: { authorization: `Bearer ${this.#secretKey}`, 'content-type': 'application/json' },
      signal: AbortSignal.timeout(this.#timeoutMs),
      redirect: 'error',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await response.json()) as { status?: unknown; message?: unknown; data?: unknown } | null;
    return {
      httpStatus: response.status,
      ok: response.ok && json?.status === true,
      message: typeof json?.message === 'string' ? json.message : `HTTP ${response.status}`,
      data: json?.data,
    };
  }
}

/**
 * Only these three are clearly final. Paystack lists others, such as abandoned and blocked, without saying whether the
 * money can still move, so they count as unfinished and the budget stays reserved.
 */
function readStatus(raw: string): { status: PayoutStatus; note?: string } {
  if (raw === 'success' || raw === 'failed' || raw === 'reversed') return { status: raw };
  if (raw === 'otp') {
    return { status: 'processing', note: 'Paystack is waiting for a one-time code. Turn off transfer confirmation in its dashboard.' };
  }
  return raw === 'pending' ? { status: 'processing' } : { status: 'processing', note: `Paystack status: ${raw}` };
}

function toNumber(kobo: bigint): number {
  if (kobo <= 0n || kobo > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('amount out of range');
  return Number(kobo);
}

function field(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[name] : undefined;
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : 'request failed';
}
