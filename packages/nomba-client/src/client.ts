import {
  toMajor, toMinor, type PaymentProvider, type PayoutEvent, type PayoutLookup, type PayoutRequest, type PayoutResult,
  type PayoutStatus,
} from '@agent-wallet/provider';
import { parseTransferEvent, SIGNATURE_HEADER, TIMESTAMP_HEADER, verifySignature } from './webhook';

// Public source for every Nomba detail here: docs/SOURCES.md

/** Nomba's keys do not say whether they are live. This address does: it refuses live keys and never moves real money. */
const BASE_URL = 'https://sandbox.nomba.com';

/** Tokens last 30 minutes, and Nomba asks for a new one at least 5 minutes before that. */
const TOKEN_MS = 25 * 60_000;

const SUCCESS_CODES = ['00', '200', '201'];

/** Why Nomba cannot take this payout, checked before anything is sent. The mock uses it too. */
export function cannotSend({ amount, currency }: PayoutRequest): string | null {
  if (currency !== 'NGN') return 'Only NGN payouts are supported with Nomba.';
  return amount <= 0n ? 'The amount must be more than zero. Nothing was sent.' : null;
}

interface Reply {
  httpStatus: number;
  ok: boolean;
  /** Often a code in words, such as INSUFFICIENT_BALANCE. */
  description: string;
  message: string;
  data: unknown;
}

/** Signing in failed, so the request itself was not accepted. */
class SignInError extends Error {
  override readonly name = 'SignInError';
}

export interface NombaClientOptions {
  accountId: string;
  clientId: string;
  clientSecret: string;
  /** The signature key from the webhook settings. Without it, webhooks are refused and only status checks are used. */
  webhookKey?: string | undefined;
  timeoutMs?: number;
  fetch?: typeof fetch;
  now?: () => number;
}

/** Sandbox only, until it has been proved against Nomba's own sandbox. */
export class NombaClient implements PaymentProvider {
  readonly id = 'nomba';
  readonly name = 'Nomba';
  readonly mode = 'test';
  readonly signatureHeader = SIGNATURE_HEADER;
  readonly signsWebhooks = false; // it signs some fields, but not the reference or the amount
  readonly #options: NombaClientOptions;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  /** Shared by every request, because Nomba keeps one session: signing in twice can end the first one. */
  #session: { token: Promise<string>; until: number } | undefined;

  constructor(options: NombaClientOptions) {
    if (!options.accountId || !options.clientId || !options.clientSecret) {
      throw new Error('Nomba needs an account ID, a client ID and a client secret, all from its sandbox keys');
    }
    this.#options = options;
    this.#timeoutMs = options.timeoutMs ?? 30_000;
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? Date.now;
  }

  async payout(request: PayoutRequest): Promise<PayoutResult> {
    const problem = cannotSend(request);
    if (problem) return { kind: 'rejected', message: problem };
    let reply: Reply;
    try {
      reply = await this.#call('POST', '/v2/transfers/bank', {
        amount: toMajor(request.amount),
        accountNumber: request.accountNumber,
        accountName: request.accountName,
        bankCode: request.bankCode,
        merchantTxRef: request.reference,
        senderName: request.customer.name,
        narration: request.narration,
      });
    } catch (error) {
      if (error instanceof SignInError) return { kind: 'rejected', message: `${error.message} Nothing was sent.` };
      return { kind: 'unknown', message: describe(error) };
    }
    if (reply.ok) {
      const raw = field(reply.data, 'status');
      return typeof raw === 'string' && raw
        ? { kind: 'accepted', ...readStatus(raw) }
        : { kind: 'unknown', message: 'unrecognised transfer status' };
    }
    // The only refusal documented as creating no transaction. A reference that was already used is also a 400.
    const refused = reply.httpStatus === 400 && reply.description === 'INSUFFICIENT_BALANCE';
    return { kind: refused ? 'rejected' : 'unknown', message: reply.message };
  }

  async getPayout(reference: string): Promise<PayoutLookup> {
    try {
      const { httpStatus, ok, message, data } = await this.#call(
        'GET', `/v1/transactions/accounts/single?${new URLSearchParams({ merchantTxRef: reference })}`,
      );
      if (httpStatus === 404 && /^(transaction|record) not found\.?$/i.test(message)) return { kind: 'not_found' };
      if (!ok) return { kind: 'unknown', message };
      // If the search was ignored, this could be another transaction. Never guess.
      const theirs = field(data, 'merchantTxRef') ?? field(field(data, 'meta'), 'merchantTxRef');
      const raw = field(data, 'status');
      if (theirs !== reference || field(data, 'type') !== 'transfer' || typeof raw !== 'string') {
        return { kind: 'unknown', message: 'unrecognised transfer' };
      }
      // No currency comes back. These transfers are only ever in naira.
      return { kind: 'found', status: readStatus(raw).status, amount: toMinor(field(data, 'amount')), currency: 'NGN' };
    } catch (error) {
      return { kind: 'unknown', message: describe(error) };
    }
  }

  async resolveAccount(bankCode: string, accountNumber: string): Promise<string | null> {
    const reply = await this.#call('POST', '/v1/transfers/bank/lookup', { accountNumber, bankCode });
    const name = field(reply.data, 'accountName');
    if (reply.ok && typeof name === 'string' && name) return name;
    // The wording for a bad account is not documented.
    const badAccount = /account|bank/i.test(`${reply.description} ${reply.message}`);
    if ((reply.httpStatus === 400 || reply.httpStatus === 404) && badAccount) return null;
    throw new Error(`Nomba could not check the account: ${reply.message}`);
  }

  async availableBalance(currency: string): Promise<bigint> {
    const reply = await this.#call('GET', '/v1/accounts/balance');
    if (!reply.ok || field(reply.data, 'currency') !== currency) {
      throw new Error(`Nomba returned no ${currency} balance: ${reply.message}`);
    }
    return toMinor(field(reply.data, 'amount'));
  }

  verifyWebhook(
    rawBody: string, signature: string | undefined, header: (name: string) => string | undefined = () => undefined,
  ): boolean {
    return verifySignature(rawBody, signature, header(TIMESTAMP_HEADER), this.#options.webhookKey ?? '');
  }

  parseWebhook(rawBody: string): PayoutEvent | null {
    return parseTransferEvent(rawBody);
  }

  async #call(method: string, path: string, body?: unknown): Promise<Reply> {
    const session = this.#signIn();
    const reply = await this.#send(method, path, body, await session.token);
    if (reply.httpStatus !== 401) return reply;
    // Another sign-in can end a token early. A 401 is refused before anything happens, so sending it again is safe.
    if (this.#session === session) this.#session = undefined;
    return this.#send(method, path, body, await this.#signIn().token);
  }

  #signIn() {
    if (this.#session && this.#now() < this.#session.until) return this.#session;
    const session = { token: this.#issueToken(), until: this.#now() + TOKEN_MS };
    this.#session = session;
    session.token.catch(() => {
      if (this.#session === session) this.#session = undefined; // so the next request tries again
    });
    return session;
  }

  async #issueToken(): Promise<string> {
    let reply: Reply;
    try {
      reply = await this.#send('POST', '/v1/auth/token/issue', {
        grant_type: 'client_credentials', client_id: this.#options.clientId, client_secret: this.#options.clientSecret,
      });
    } catch (error) {
      throw new SignInError(`Could not sign in to Nomba (${describe(error)}).`);
    }
    const token = field(reply.data, 'access_token');
    if (reply.ok && typeof token === 'string' && token) return token;
    throw new SignInError(`Could not sign in to Nomba (${reply.message}).`);
  }

  async #send(method: string, path: string, body?: unknown, token?: string): Promise<Reply> {
    const response = await this.#fetch(BASE_URL + path, {
      method,
      headers: {
        accountId: this.#options.accountId,
        'content-type': 'application/json',
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      signal: AbortSignal.timeout(this.#timeoutMs),
      redirect: 'error',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await response.json()) as Partial<Record<'code' | 'description' | 'message' | 'data', unknown>> | null;
    const description = typeof json?.description === 'string' ? json.description : '';
    return {
      httpStatus: response.status,
      ok: response.ok && SUCCESS_CODES.includes(String(json?.code)),
      description,
      message: typeof json?.message === 'string' && json.message ? json.message : description || `HTTP ${response.status}`,
      data: json?.data,
    };
  }
}

/** Only these two are final. Nomba may still retry the others, so the budget stays reserved. */
function readStatus(raw: string): { status: PayoutStatus; note?: string } {
  const status = raw.toUpperCase(); // Nomba says the case can vary
  if (status === 'SUCCESS') return { status: 'success' };
  if (status === 'REFUND') return { status: 'reversed' };
  return ['NEW', 'PENDING_BILLING', 'PROCESSING'].includes(status)
    ? { status: 'processing' }
    : { status: 'processing', note: `Nomba status: ${raw}` };
}

function field(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[name] : undefined;
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : 'request failed';
}
