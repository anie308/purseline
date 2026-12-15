import {
  toMajor, toMinor, type Mode, type PaymentProvider, type PayoutEvent, type PayoutLookup, type PayoutRequest, type PayoutResult,
} from '@agent-wallet/provider';
import { parseTransferEvent, SIGNATURE_HEADER, verifySignature } from './webhook';

// Public source for every Kora detail here: docs/SOURCES.md

type KoraStatus = 'processing' | 'success' | 'failed';

const BASE_URL = 'https://api.korapay.com/merchant/api/v1';

/** The wrong bank or account, as opposed to Kora having a problem. The first wording is from the live sandbox. */
const ACCOUNT_NOT_FOUND = /couldn't find this bank account|unable to resolve|invalid account|invalid bank/i;

/** Errors Kora documents as happening before a payout is initiated. */
const REJECTED_BEFORE_INITIATION = [
  'unable to resolve bank account',
  'invalid account',
  'invalid bank provided',
  'insufficient funds in disbursement wallet',
];

interface Reply {
  httpStatus: number;
  ok: boolean;
  message: string;
  data: Record<string, unknown>;
}

export interface KoraClientOptions {
  secretKey: string;
  /** Live has to be asked for. Kora uses one address for both modes, so only the key tells them apart. */
  mode?: Mode;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export class KoraClient implements PaymentProvider {
  readonly id = 'kora';
  readonly name = 'Kora';
  readonly signatureHeader = SIGNATURE_HEADER;
  readonly signsWebhooks = true;
  readonly mode: Mode;
  readonly #secretKey: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;

  constructor(options: KoraClientOptions) {
    this.mode = options.mode ?? 'test';
    if (!options.secretKey.startsWith(`sk_${this.mode}_`)) {
      throw new Error(`In ${this.mode} mode, the Kora secret key must start with sk_${this.mode}_`);
    }
    this.#secretKey = options.secretKey;
    this.#timeoutMs = options.timeoutMs ?? 30_000;
    this.#fetch = options.fetch ?? fetch;
  }

  async payout(request: PayoutRequest): Promise<PayoutResult> {
    const body = {
      reference: request.reference,
      destination: {
        type: 'bank_account',
        amount: toMajor(request.amount),
        currency: request.currency,
        narration: request.narration,
        bank_account: { bank: request.bankCode, account: request.accountNumber },
        customer: request.customer,
      },
    };
    let reply: Reply;
    try {
      reply = await this.#call('POST', '/transactions/disburse', body);
    } catch (error) {
      return { kind: 'unknown', message: describe(error) };
    }
    if (reply.ok) {
      const status = parseStatus(reply.data.status);
      return status ? { kind: 'accepted', status } : { kind: 'unknown', message: 'unrecognised payout status' };
    }
    const message = reply.message.toLowerCase();
    const rejected =
      reply.httpStatus >= 400 &&
      reply.httpStatus < 500 &&
      REJECTED_BEFORE_INITIATION.some((known) => message.startsWith(known));
    return { kind: rejected ? 'rejected' : 'unknown', message: reply.message };
  }

  async getPayout(reference: string): Promise<PayoutLookup> {
    try {
      const reply = await this.#call('GET', `/transactions/${encodeURIComponent(reference)}`);
      if (reply.ok) {
        const status = parseStatus(reply.data.status);
        if (!status) return { kind: 'unknown', message: 'unrecognised payout status' };
        return { kind: 'found', status, amount: toMinor(reply.data.amount), currency: String(reply.data.currency) };
      }
      if (/^transaction not found/i.test(reply.message)) return { kind: 'not_found' };
      return { kind: 'unknown', message: reply.message };
    } catch (error) {
      return { kind: 'unknown', message: describe(error) };
    }
  }

  async resolveAccount(bankCode: string, accountNumber: string, currency: string): Promise<string | null> {
    const reply = await this.#call('POST', '/misc/banks/resolve', { bank: bankCode, account: accountNumber, currency });
    if (reply.ok && typeof reply.data.account_name === 'string') return reply.data.account_name;
    const badAccountNumber = reply.httpStatus === 422 && 'account' in reply.data;
    const notFound = reply.httpStatus >= 400 && reply.httpStatus < 500 && ACCOUNT_NOT_FOUND.test(reply.message);
    if (badAccountNumber || notFound) return null;
    throw new Error(`Kora could not check the account: ${reply.message}`);
  }

  async availableBalance(currency: string): Promise<bigint> {
    const reply = await this.#call('GET', '/balances');
    const balance = reply.data[currency] as { available_balance?: unknown } | undefined;
    if (!reply.ok || !balance) throw new Error(`Kora returned no ${currency} balance: ${reply.message}`);
    return toMinor(balance.available_balance);
  }

  verifyWebhook(rawBody: string, signature: string | undefined): boolean {
    return verifySignature(rawBody, signature, this.#secretKey);
  }

  parseWebhook(rawBody: string): PayoutEvent | null {
    return parseTransferEvent(rawBody);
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
      data: (json?.data ?? {}) as Record<string, unknown>,
    };
  }
}

function parseStatus(value: unknown): KoraStatus | null {
  return value === 'processing' || value === 'success' || value === 'failed' ? value : null;
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : 'request failed';
}
