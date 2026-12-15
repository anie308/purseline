import {
  toMinor, type PaymentProvider, type PayoutEvent, type PayoutLookup, type PayoutRequest, type PayoutResult,
  type PayoutStatus,
} from '@agent-wallet/provider';
import { HASH_HEADER, parseTransferEvent, TEST_ENDING, verifyHash } from './webhook';

// Public source for every Flutterwave detail here: docs/SOURCES.md

const BASE_URL = 'https://api.flutterwave.com/v3';

/** The amount is documented as a 32-bit integer, in naira. */
const MAX_NAIRA = 2_147_483_647n;

/** Why Flutterwave cannot take this payout, checked before anything is sent. The mock uses it too. */
export function cannotSend({ amount, currency }: PayoutRequest): string | null {
  if (currency !== 'NGN') return 'Only NGN payouts are supported with Flutterwave.';
  return amount % 100n !== 0n || amount < 100n || amount / 100n > MAX_NAIRA
    ? 'Flutterwave only takes whole naira, up to 2,147,483,647. Nothing was sent.'
    : null;
}

interface Reply {
  httpStatus: number;
  ok: boolean;
  message: string;
  data: unknown;
}

export interface FlutterwaveClientOptions {
  secretKey: string;
  /** The secret hash from the webhook settings. Without it, webhooks are refused and only status checks are used. */
  webhookHash?: string | undefined;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** Version 3 of the API. Test mode only, until it has been proved against Flutterwave's own test mode. */
export class FlutterwaveClient implements PaymentProvider {
  readonly id = 'flutterwave';
  readonly name = 'Flutterwave';
  readonly mode = 'test';
  readonly signatureHeader = HASH_HEADER;
  readonly signsWebhooks = false;
  readonly #secretKey: string;
  readonly #webhookHash: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;

  constructor(options: FlutterwaveClientOptions) {
    if (!options.secretKey.startsWith('FLWSECK_TEST-')) {
      throw new Error('The Flutterwave secret key must start with FLWSECK_TEST-');
    }
    this.#secretKey = options.secretKey;
    this.#webhookHash = options.webhookHash ?? '';
    this.#timeoutMs = options.timeoutMs ?? 35_000; // Flutterwave gives up after about 28 seconds
    this.#fetch = options.fetch ?? fetch;
  }

  async payout(request: PayoutRequest): Promise<PayoutResult> {
    const problem = cannotSend(request);
    if (problem) return { kind: 'rejected', message: problem };
    let reply: Reply;
    try {
      reply = await this.#call('POST', '/transfers', {
        account_bank: request.bankCode,
        account_number: request.accountNumber,
        amount: Number(request.amount / 100n),
        currency: request.currency,
        debit_currency: request.currency,
        beneficiary_name: request.accountName,
        narration: request.narration,
        reference: request.reference + TEST_ENDING,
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
    // The only refusal with documented wording. Anything else could be a reference that was already used, so look it up.
    const refused = reply.httpStatus === 400 && /^\w+ is required$/i.test(reply.message);
    return { kind: refused ? 'rejected' : 'unknown', message: reply.message };
  }

  async getPayout(reference: string): Promise<PayoutLookup> {
    const theirs = reference + TEST_ENDING;
    try {
      const { ok, message, data } = await this.#call('GET', `/transfers?${new URLSearchParams({ reference: theirs })}`);
      if (!ok) return { kind: 'unknown', message };
      if (!Array.isArray(data)) return { kind: 'unknown', message: 'unrecognised list of transfers' };
      if (data.length === 0) return { kind: 'not_found' };
      // Anything but exactly one match means the filter did not work, or the reference was used twice. Never guess.
      const matches: unknown[] = data.filter((transfer) => field(transfer, 'reference') === theirs);
      const raw = field(matches[0], 'status');
      if (matches.length !== 1 || typeof raw !== 'string') return { kind: 'unknown', message: 'unrecognised transfer' };
      return {
        kind: 'found',
        status: readStatus(raw).status,
        amount: toMinor(field(matches[0], 'amount')),
        currency: String(field(matches[0], 'currency')),
      };
    } catch (error) {
      return { kind: 'unknown', message: describe(error) };
    }
  }

  async resolveAccount(bankCode: string, accountNumber: string): Promise<string | null> {
    const reply = await this.#call('POST', '/accounts/resolve', { account_number: accountNumber, account_bank: bankCode });
    const name = field(reply.data, 'account_name');
    if (reply.ok && typeof name === 'string' && name) return name;
    // The wording is not documented. A 400 can also mean this server's IP address is not allowed, not a bad account.
    const badAccount = /account|bank/i.test(reply.message) && !/\bip\b|whitelist/i.test(reply.message);
    if (reply.httpStatus === 400 && badAccount) return null;
    throw new Error(`Flutterwave could not check the account: ${reply.message}`);
  }

  async availableBalance(currency: string): Promise<bigint> {
    const reply = await this.#call('GET', `/balances/${encodeURIComponent(currency)}`);
    if (!reply.ok || field(reply.data, 'currency') !== currency) {
      throw new Error(`Flutterwave returned no ${currency} balance: ${reply.message}`);
    }
    return toMinor(field(reply.data, 'available_balance'));
  }

  verifyWebhook(_rawBody: string, hash: string | undefined): boolean {
    return verifyHash(hash, this.#webhookHash);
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
      ok: response.ok && json?.status === 'success', // an error can come back as a 200
      message: typeof json?.message === 'string' ? json.message : `HTTP ${response.status}`,
      data: json?.data,
    };
  }
}

/** Anything unfamiliar counts as unfinished, so the budget stays reserved. */
function readStatus(raw: string): { status: PayoutStatus; note?: string } {
  if (raw === 'SUCCESSFUL') return { status: 'success' };
  if (raw === 'FAILED') return { status: 'failed' };
  return raw === 'NEW' || raw === 'PENDING'
    ? { status: 'processing' }
    : { status: 'processing', note: `Flutterwave status: ${raw}` };
}

function field(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[name] : undefined;
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : 'request failed';
}
