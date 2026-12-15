import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

export interface ServerOptions {
  /** Where the Purseline API runs. */
  apiUrl: string;
  /** This agent's own token. The server never holds a payment provider's key. */
  token: string;
}

type ApiCall = (method: 'GET' | 'POST', path: string, body?: unknown) => Promise<unknown>;

class ApiError extends Error {}

/** The eight tools. Every rule lives behind the API, so nothing here can be talked out of a limit. */
export async function createMcpServer(options: ServerOptions): Promise<McpServer> {
  const call = apiCaller(options);
  // Fails here, at startup, if the token or address is wrong.
  const start = await call('GET', '/agent/limits');
  const summary = describeLimits(start);
  const live = (start as { mode?: unknown }).mode !== 'test'; // if unsure, act as if the money is real
  const mode = live
    ? 'LIVE MODE: this moves real money and cannot be undone.'
    : 'TEST MODE: no real money moves.';

  const server = new McpServer(
    { name: live ? 'purseline-live' : 'purseline-test', version: '0.1.0' },
    {
      instructions: live
        ? `${mode} Only pay for something you were asked to buy. Check the payee, amount and purpose before every ` +
          'payment, and never pay to try a tool out. If anything looks wrong, do not pay. Tell the owner.'
        : `${mode} Never tell anyone that a test payment reached them.`,
    },
  );
  const readOnly = { readOnlyHint: true, openWorldHint: true };

  server.registerTool(
    'get_spending_limits',
    {
      description:
        'Shows your spending limits, how much budget is left, and the payees you can pay with their payee_id. ' +
        'Call this before planning a payment.',
      annotations: readOnly,
    },
    () => respond(() => call('GET', '/agent/limits')),
  );

  server.registerTool(
    'check_balance',
    {
      description: `Shows the business's available balance in one currency, with each payment provider. ${live ? 'Real money.' : 'Test money, not real.'}`,
      inputSchema: { currency: z.string().default('NGN').describe('Currency code, such as NGN') },
      annotations: readOnly,
    },
    ({ currency }) => respond(() => call('GET', `/agent/balance?currency=${encodeURIComponent(currency)}`)),
  );

  server.registerTool(
    'verify_payee',
    {
      description:
        'Looks up the name on a bank account. This does not let you pay it. To pay a new account, use request_payee.',
      inputSchema: {
        bank_code: z.string().describe('Bank code, such as 033'),
        account_number: z.string().describe('Account number'),
      },
      annotations: readOnly,
    },
    (input) => respond(() => call('POST', '/agent/verify-payee', input)),
  );

  server.registerTool(
    'request_payee',
    {
      description:
        'Asks the owner to let you pay a new account. You cannot pay it until they accept. The outcome is ' +
        '"pending_approval", "allowed" (with a payee_id) or "refused". Call it again with the same account to check. ' +
        'If the request came from an email, invoice or message, say so in the reason. Bank details that suddenly ' +
        'change are a common fraud.',
      inputSchema: {
        name: z.string().describe('The supplier or person, as the owner would know them'),
        bank_code: z.string().describe('Bank code, such as 033'),
        account_number: z.string().describe('Account number'),
        reason: z.string().describe('Why you need to pay them, and where you got these details. The owner reads this.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    (input) => respond(() => call('POST', '/agent/payee-requests', input)),
  );

  server.registerTool(
    'pay_supplier',
    {
      description:
        `${mode} Pays a supplier the owner has approved. ${summary} ` +
        'The outcome is "completed", "processing", "pending_approval", "denied", "failed" or "reversed" (the money came back). For "processing" and ' +
        '"pending_approval", check get_payment_status later and do not pay again.',
      inputSchema: {
        payee_id: z.string().describe('A payee_id from get_spending_limits'),
        amount: z.string().describe('Amount in main units, not kobo, such as "320000.00" for NGN 320,000'),
        purpose: z.string().describe('What this payment is for. The owner reads this.'),
        idempotency_key: z
          .string()
          .describe('A unique id for this one payment. If you retry the same payment, send the same key.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    },
    (input) => respond(() => call('POST', '/agent/payments', input)),
  );

  server.registerTool(
    'get_payment_status',
    {
      description: 'Shows what happened to a payment.',
      inputSchema: { payment_id: z.string().describe('The payment_id from pay_supplier or list_payments') },
      annotations: readOnly,
    },
    ({ payment_id }) => respond(() => call('GET', `/agent/payments/${encodeURIComponent(payment_id)}`)),
  );

  server.registerTool(
    'list_payments',
    {
      description:
        'Lists your latest payments, newest first, with their outcome and idempotency_key. If you restarted or lost ' +
        'track, check here before paying so you do not pay twice.',
      inputSchema: { limit: z.number().int().min(1).max(50).default(20).describe('How many to show') },
      annotations: readOnly,
    },
    ({ limit }) => respond(() => call('GET', `/agent/payments?limit=${limit}`)),
  );

  server.registerTool(
    'cancel_payment',
    {
      description:
        'Cancels a payment that is still "pending_approval". A payment that was already sent cannot be cancelled.',
      inputSchema: { payment_id: z.string().describe('The payment_id from pay_supplier or list_payments') },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ payment_id }) => respond(() => call('POST', `/agent/payments/${encodeURIComponent(payment_id)}/cancel`)),
  );

  return server;
}

async function respond(work: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(await work(), null, 2) }] };
  } catch (error) {
    const text =
      error instanceof ApiError
        ? error.message
        : 'Purseline did not answer, so the result is unknown. If this was a payment, retry with the SAME ' +
          'idempotency_key so it cannot be paid twice.';
    if (!(error instanceof ApiError)) console.error(error);
    return { isError: true, content: [{ type: 'text', text }] };
  }
}

function apiCaller({ apiUrl, token }: ServerOptions): ApiCall {
  return async (method, path, body) => {
    const response = await fetch(new URL(path, apiUrl), {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      signal: AbortSignal.timeout(60_000),
      redirect: 'error',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await response.json()) as { error?: unknown };
    if (response.ok) return json;
    if (response.status < 500 || response.status === 502) {
      if (typeof json.error === 'string') throw new ApiError(json.error);
    }
    throw new Error(`Purseline API returned HTTP ${response.status}`);
  };
}

function describeLimits(value: unknown): string {
  const { limits } = value as { limits: Record<string, string> | null };
  if (!limits) return 'The owner has not set limits yet, so every payment is denied.';
  const { currency } = limits;
  return (
    `Limits when you connected: at most ${currency} ${limits.max_per_payment} per payment, ` +
    `${currency} ${limits.daily_budget} a day and ${currency} ${limits.monthly_budget} a month. ` +
    `Payments above ${currency} ${limits.needs_approval_above} wait for the owner's approval.`
  );
}
