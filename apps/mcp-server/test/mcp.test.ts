/**
 * The primary demo, end to end: a real MCP client starts the real MCP server as a
 * separate process, which talks HTTP to the real API and Postgres. Only Kora is mocked.
 */
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { createApp, createDataSource, OwnerService, PaymentsService, type ApprovalNotice } from '@agent-wallet/api';
import { MockKora } from '@agent-wallet/kora-client/mock';
import { Providers } from '@agent-wallet/provider';

const kora = new MockKora();
const notices: ApprovalNotice[] = [];
let app: Awaited<ReturnType<typeof createApp>>;
let db: ReturnType<typeof createDataSource>;
let client: Client;
let url: string;
let ownerToken: string;
let agentId: string;

const asOwner = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(url + path, {
    method,
    headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${path} -> ${response.status}`).toBe(true);
  return response.json() as Promise<any>;
};
const tool = async (name: string, args: Record<string, unknown> = {}) => {
  const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  const text = result.content[0]!.text;
  return result.isError ? { error: text } : JSON.parse(text);
};
const sendWebhook = async (paymentId: string) => {
  const { rawBody, signature } = kora.settle(`aw-${paymentId}`);
  return fetch(`${url}/webhooks/kora`, {
    method: 'POST', body: rawBody, headers: { 'content-type': 'application/json', 'x-korapay-signature': signature },
  });
};

beforeAll(async () => {
  db = await createDataSource(inject('databaseUrl')).initialize();
  await db.runMigrations();
  const owners = new OwnerService(db, new Providers(kora));
  const payments = new PaymentsService({
    db, providers: new Providers(kora), notifyOwner: async (n) => void notices.push(n),
  });
  app = await createApp(owners, payments);
  await app.listen(0, '127.0.0.1');
  url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;

  ownerToken = (await owners.createOwner('Made-up Office Supplies', 'owner@example.com')).token;
  const agent = await asOwner('POST', '/agents', { name: 'procurement' });
  agentId = agent.id;
  await asOwner('PUT', `/agents/${agentId}/policy`, {
    currency: 'NGN', per_payment_cap: '1000000', approval_threshold: '500000',
    daily_budget: '2000000', monthly_budget: '10000000', max_payments_per_hour: 20,
  });
  const payee = await asOwner('POST', '/payees', {
    name: 'Example Furniture', bank_code: '033', account_number: '0000000000', currency: 'NGN',
  });
  expect(payee).toMatchObject({ verified_name: 'TEST ACCOUNT', allowlisted: false });
  await asOwner('PATCH', `/payees/${payee.id}`, { allowlisted: true });

  client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('../src/main.ts', import.meta.url))],
    env: { AGENT_WALLET_URL: url, AGENT_WALLET_TOKEN: agent.token },
  }));
});
afterAll(async () => {
  await client?.close();
  await app?.close();
  await db?.destroy();
});

it('offers exactly eight tools, and tells the agent its limits and that this is a test', async () => {
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual([
    'cancel_payment', 'check_balance', 'get_payment_status', 'get_spending_limits', 'list_payments', 'pay_supplier',
    'request_payee', 'verify_payee',
  ]);
  const pay = tools.find((t) => t.name === 'pay_supplier')!.description;
  expect(pay).toContain('at most NGN 1000000.00 per payment');
  expect(pay).toContain('above NGN 500000.00 wait');
  expect(pay).toContain('TEST MODE');
  expect(client.getServerVersion()?.name).toBe('purseline-test');
});

it('runs the whole demo', async () => {
  const before = await tool('get_spending_limits');
  const payee_id = before.payees[0].payee_id;
  expect(before.limits.daily_budget_left).toBe('2000000.00');

  // 1. Under the threshold: paid at once, and completed when the webhook arrives.
  const first = await tool('pay_supplier', { payee_id, amount: '320000.00', purpose: '4 office desks', idempotency_key: 'desks-1' });
  expect(first.outcome).toBe('processing');
  expect((await sendWebhook(first.payment_id)).status).toBe(200);
  expect((await tool('get_payment_status', { payment_id: first.payment_id })).outcome).toBe('completed');

  // Retrying the same call does not pay again.
  const retry = await tool('pay_supplier', { payee_id, amount: '320000.00', purpose: '4 office desks', idempotency_key: 'desks-1' });
  expect(retry).toMatchObject({ payment_id: first.payment_id, outcome: 'completed' });
  expect(kora.payoutCalls).toBe(1);

  // 2. Over the threshold: held until the owner approves on the one-time page.
  const second = await tool('pay_supplier', { payee_id, amount: '850000.00', purpose: '<b>big</b> order', idempotency_key: 'desks-2' });
  expect(second.outcome).toBe('pending_approval');
  const link = `${url}/a/${notices[0]!.token}`;
  expect(JSON.stringify(second)).not.toContain(notices[0]!.token);
  for (let i = 0; i < 3; i++) {
    const html = await (await fetch(link)).text(); // a link preview opening the page changes nothing
    expect(html).toContain('NGN 850,000.00');
    expect(html).not.toContain('<b>big</b>');
  }
  expect((await asOwner('GET', '/approvals'))[0]).toMatchObject({ payment_id: second.payment_id, amount: '850000.00' });
  const approve = () => fetch(link, { method: 'POST', body: new URLSearchParams({ decision: 'approve' }) });
  expect(await (await approve()).text()).toContain('on its way');
  expect(await (await approve()).text()).toContain('already used');
  await sendWebhook(second.payment_id);
  expect((await tool('get_payment_status', { payment_id: second.payment_id })).outcome).toBe('completed');

  // 3. An account the owner never added: denied, with a reason.
  const third = await tool('pay_supplier', { payee_id: '0123456789', amount: '50000', purpose: 'invoice', idempotency_key: 'x' });
  expect(third).toMatchObject({ outcome: 'denied', reasons: [{ code: 'PAYEE_UNKNOWN' }] });

  expect((await tool('get_spending_limits')).limits.daily_budget_left).toBe('830000.00');
  expect(kora.payouts.size).toBe(2);

  const log = await asOwner('GET', `/audit?agent_id=${agentId}`);
  expect(log.filter((e: any) => e.action === 'payment.requested')).toHaveLength(3);
  expect((await asOwner('GET', '/intents?status=denied'))[0]).toMatchObject({ amount: '50000.00', requested_payee: '0123456789' });
});

it('lists its payments, cancels one, and suggests a payee the owner then allows', async () => {
  const before = await tool('get_spending_limits');
  const held = await tool('pay_supplier', {
    payee_id: before.payees[0].payee_id, amount: '600000', purpose: 'shelves', idempotency_key: 'shelves-1',
  });
  expect(held).toMatchObject({ outcome: 'pending_approval', mode: 'test' });
  const list = await tool('list_payments', { limit: 2 });
  expect(list.payments).toHaveLength(2);
  expect(list.payments[0]).toMatchObject({
    payment_id: held.payment_id, outcome: 'pending_approval', amount: '600000.00', idempotency_key: 'shelves-1', payee: 'Example Furniture',
  });
  const token = notices.at(-1)!.token;
  expect(JSON.stringify(list)).not.toContain(token);
  expect((await tool('cancel_payment', { payment_id: held.payment_id })).outcome).toBe('cancelled');
  expect(await (await fetch(`${url}/a/${token}`)).text()).toContain('was cancelled');

  const ask = { name: 'New Chairs Ltd', bank_code: '044', account_number: '1111111111', reason: 'Cheaper chairs' };
  expect(await tool('request_payee', ask)).toMatchObject({ outcome: 'pending_approval', payee_id: null });
  const [request] = await asOwner('GET', '/payee-requests');
  await asOwner('POST', `/payee-requests/${request.id}/decision`, { decision: 'accept' });
  const { payee_id } = await tool('request_payee', ask);
  expect((await tool('get_spending_limits')).payees).toContainEqual(expect.objectContaining({ payee_id, name: 'New Chairs Ltd' }));
});

it('reads the balance and looks up an account name', async () => {
  expect(await tool('check_balance')).toMatchObject({
    currency: 'NGN', balances: [{ provider: 'Kora', available: '10000000.00' }],
  });
  expect(await tool('verify_payee', { bank_code: '033', account_number: '0000000000' })).toMatchObject({ found: true });
  expect(await tool('verify_payee', { bank_code: '011', account_number: '9999999999' })).toMatchObject({ found: false });
});

it.each(['1,000', '₦500', '-5', '1.234', '1e3', ''])('rejects the amount "%s" in plain words', async (amount) => {
  const result = await tool('pay_supplier', { payee_id: 'x', amount, purpose: 'p', idempotency_key: 'bad' });
  expect(result.error).toContain('must be an amount like');
});

it('keeps agents and owners apart', async () => {
  const get = (path: string, token?: string) =>
    fetch(url + path, { headers: token ? { authorization: `Bearer ${token}` } : {} }).then((r) => r.status);
  const other = await asOwner('POST', '/agents', { name: 'other' });
  expect(await get('/agents')).toBe(401);
  expect(await get('/agents', other.token)).toBe(401);
  expect(await get('/approvals', other.token)).toBe(401);
  expect(await get('/agent/limits', ownerToken)).toBe(401);
  expect(await get('/agent/limits', 'awt_guess')).toBe(401);
  expect(await get('/agent/limits', other.token)).toBe(200);
  const mine = (await asOwner('GET', `/intents?agent_id=${agentId}`))[0];
  expect(await get(`/agent/payments/${mine.id}`, other.token)).toBe(404);
});

it('rejects a forged webhook', async () => {
  const response = await fetch(`${url}/webhooks/kora`, {
    method: 'POST', body: '{"event":"transfer.success","data":{}}',
    headers: { 'content-type': 'application/json', 'x-korapay-signature': 'f'.repeat(64) },
  });
  expect(response.status).toBe(401);
});

it('cuts off a revoked agent at once', async () => {
  await asOwner('POST', `/agents/${agentId}/revoke`);
  expect((await tool('get_spending_limits')).error).toContain('not valid');
});

it('does not save a payee whose account does not exist', async () => {
  const response = await fetch(`${url}/payees`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Typo', bank_code: '011', account_number: '9999999999', currency: 'NGN' }),
  });
  expect(response.status).toBe(400);
  expect((await asOwner('GET', '/payees')).map((p: any) => p.name)).not.toContain('Typo');
});

it('gives the owner what the dashboard shows, and nothing from another owner', async () => {
  expect(await asOwner('GET', `/agents/${agentId}`)).toMatchObject({
    id: agentId, name: 'procurement', status: 'revoked', max_payments_per_hour: 20, // revoked by the test above
    limits: { needs_approval_above: '500000.00', daily_budget: '2000000.00' },
  });
  const ledger = await asOwner('GET', '/ledger');
  expect(ledger).toContainEqual(expect.objectContaining({
    posting: 'settle', debit_account: 'spent', credit_account: 'reserved', agent: 'procurement', payee: 'Example Furniture',
  }));
  const payments = await asOwner('GET', '/intents');
  expect(payments[0]).toMatchObject({ agent: expect.any(String), amount: expect.stringMatching(/^\d+\.\d{2}$/) });
  expect(await asOwner('GET', '/audit/integrity')).toEqual({ intact: true });

  const stranger = (await new OwnerService(db, new Providers(kora)).createOwner('Someone Else', 'else@example.com')).token;
  const as = (path: string) => fetch(url + path, { headers: { authorization: `Bearer ${stranger}` } });
  expect((await as(`/agents/${agentId}`)).status).toBe(404);
  for (const path of ['/agents', '/payees', '/payee-requests', '/intents', '/ledger', '/approvals']) {
    expect(await (await as(path)).json(), path).toEqual([]);
  }
  const audit = (await (await as('/audit')).json()) as { agent: string | null }[];
  expect(audit.every((row) => row.agent === null)).toBe(true);
});
