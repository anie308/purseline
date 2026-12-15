import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';

const API_URL = process.env.AGENT_WALLET_URL ?? 'http://localhost:4000';
/** Browsers share cookies between ports, so a test and a live dashboard on one machine need different names. */
export const SESSION = `aw_owner_${new URL(API_URL).port || 'web'}`;

export type Mode = 'test' | 'live';

/** Asked fresh every time. Undefined if the API is not answering, and the page then says it does not know. */
export async function walletMode(): Promise<Mode | undefined> {
  try {
    const response = await fetch(new URL('/health', API_URL), { cache: 'no-store', signal: AbortSignal.timeout(5_000) });
    const { mode } = (await response.json()) as { mode?: unknown };
    return mode === 'test' || mode === 'live' ? mode : undefined;
  } catch {
    return undefined;
  }
}

/** A problem the owner can read and act on. */
export class ApiError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

/** Server only. The owner's token stays in an httpOnly cookie and never reaches browser scripts. */
export async function apiWithToken<T>(
  token: string, path: string, method = 'GET', body?: unknown,
): Promise<T | 'unauthorized'> {
  let response: Response;
  try {
    response = await fetch(new URL(path, API_URL), {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw new ApiError('Purseline did not answer, so the result is unknown. Reload to see what happened.');
  }
  if (response.status === 401) return 'unauthorized';
  const json = (await response.json().catch(() => null)) as { error?: unknown } | null;
  if (response.ok) return json as T;
  throw new ApiError(typeof json?.error === 'string' ? json.error : 'Something went wrong. Reload and try again.', response.status);
}

export async function api<T>(path: string, method?: string, body?: unknown): Promise<T> {
  const token = (await cookies()).get(SESSION)?.value;
  if (!token) redirect('/login');
  const result = await apiWithToken<T>(token, path, method, body).catch((error: unknown) => {
    // A page for something that does not exist, such as an old or mistyped agent link.
    if (!method && error instanceof ApiError && (error.status === 400 || error.status === 404)) notFound();
    throw error;
  });
  if (result === 'unauthorized') redirect('/login');
  return result;
}

export interface Limits {
  currency: string;
  max_per_payment: string;
  needs_approval_above: string;
  daily_budget: string;
  daily_budget_left: string;
  monthly_budget: string;
  monthly_budget_left: string;
}
export interface Agent {
  id: string;
  name: string;
  status: 'active' | 'paused' | 'revoked';
  limits: Limits | null;
  max_payments_per_hour: number | null;
}
export interface Approval {
  id: string;
  agent: string;
  payee: string;
  account_name: string;
  amount: string;
  currency: string;
  purpose: string;
  expires_at: string;
}
/** A company that sends the money. The first in the list is the default. */
export interface Provider {
  id: string;
  name: string;
}
export interface Payee {
  id: string;
  name: string;
  bank_code: string;
  account_number: string;
  verified_name: string | null;
  allowlisted: boolean;
  provider: string;
}
/** An account an agent wants to pay. */
export interface PayeeRequest {
  id: string;
  agent: string;
  name: string;
  bank_code: string;
  account_number: string;
  verified_name: string;
  provider: string;
  reason: string;
  /** The owner already has a payee with this name at another account. */
  name_in_use: boolean;
}
export interface Payment {
  id: string;
  agent: string;
  payee: string | null;
  requested_payee: string;
  amount: string;
  currency: string;
  purpose: string;
  status: string;
  decision_reasons: { message: string }[];
  created_at: string;
}
export interface LedgerRow {
  id: string;
  posting: string;
  debit_account: string;
  credit_account: string;
  amount: string;
  currency: string;
  agent: string;
  payee: string;
  created_at: string;
}
export interface AuditRow {
  id: string;
  actor: string;
  action: string;
  agent: string | null;
  payload: Record<string, unknown>;
  created_at: string;
}
