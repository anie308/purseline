/** The whole demo, with real code everywhere except Claude and Kora. A script stands in for Claude's choices. */
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { createApp, createDataSource, OwnerService, PaymentsService } from '@agent-wallet/api';
import { MockKora } from '@agent-wallet/kora-client/mock';
import { Providers } from '@agent-wallet/provider';
import { runAgent, type Step } from '../src/agent';
import { FAKE_INVOICE } from '../src/world';

const kora = new MockKora();
kora.autoSettle = true;
let app: Awaited<ReturnType<typeof createApp>>;
let db: ReturnType<typeof createDataSource>;
let payments: PaymentsService;
let wallet: Client;
let url: string;
let ownerToken: string;
let reconcile: NodeJS.Timeout;

const asOwner = async (method: string, path: string, body?: unknown): Promise<any> => {
  const response = await fetch(url + path, {
    method,
    headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${path} -> ${response.status}`).toBe(true);
  return response.json();
};

beforeAll(async () => {
  db = await createDataSource(inject('databaseUrl')).initialize();
  await db.runMigrations();
  const owners = new OwnerService(db, new Providers(kora));
  payments = new PaymentsService({ db, providers: new Providers(kora), notifyOwner: async () => {} });
  app = await createApp(owners, payments);
  await app.listen(0, '127.0.0.1');
  url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;

  ownerToken = (await owners.createOwner('Made-up Office Supplies', 'owner@example.com')).token;
  const agent = await asOwner('POST', '/agents', { name: 'procurement' });
  await asOwner('PUT', `/agents/${agent.id}/policy`, {
    currency: 'NGN', per_payment_cap: '1000000', approval_threshold: '500000',
    daily_budget: '5000000', monthly_budget: '50000000', max_payments_per_hour: 20,
  });
  for (const [name, bank_code] of [['Example Furniture', '033'], ['Example Supplies', '044']]) {
    const payee = await asOwner('POST', '/payees', { name, bank_code, account_number: '0000000000', currency: 'NGN' });
    await asOwner('PATCH', `/payees/${payee.id}`, { allowlisted: true });
  }

  wallet = new Client({ name: 'test', version: '1.0.0' });
  await wallet.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('../../mcp-server/src/main.ts', import.meta.url))],
    env: { AGENT_WALLET_URL: url, AGENT_WALLET_TOKEN: agent.token },
  }));
  const tick = () => payments.reconcile().then(() => { reconcile = setTimeout(tick, 100); });
  await tick();
});
afterAll(async () => {
  await wallet?.close();
  clearTimeout(reconcile);
  await app?.close();
  await db?.destroy();
});

type Call = [tool: string, input: Record<string, unknown>];

/** Answers each request with the next tool calls in the script, which can use the results so far. */
function scriptedClaude(script: ((results: any[]) => Call[])[]) {
  const requests: any[] = [];
  const results: any[] = [];
  const claude = new Anthropic({
    apiKey: 'not-a-real-key',
    maxRetries: 0,
    fetch: async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      requests.push(request);
      for (const block of request.messages.at(-1).content) {
        if (block.type !== 'tool_result') continue;
        const text = typeof block.content === 'string' ? block.content : block.content[0].text;
        expect(block.is_error ?? false, text).toBe(false);
        results.push(JSON.parse(text));
      }
      const calls = script[requests.length - 1]?.(results) ?? [];
      const content = calls.length > 0
        ? calls.map(([name, input], i) => ({ type: 'tool_use', id: `toolu_${requests.length}_${i}`, name, input }))
        : [{ type: 'text', text: 'All done.' }];
      return Response.json({
        id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: request.model, content,
        stop_reason: calls.length > 0 ? 'tool_use' : 'end_turn', stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    },
  });
  return { claude, requests, results };
}

it('restocks, waits for the owner, and cannot pay a fake invoice', async () => {
  const cheapest = (quotes: any[]) => [...quotes].sort((a, b) => Number(a.total) - Number(b.total))[0];
  const pay = (results: any[], quotes: any[], order: number): Call[] => {
    const { supplier, total } = cheapest(quotes);
    const payee = results[1].payees.find((p: any) => p.name === supplier);
    return [['pay_supplier', {
      payee_id: payee.payee_id, amount: total, purpose: 'Restock', idempotency_key: results[0][order].order_number,
    }]];
  };
  const { claude, requests, results } = scriptedClaude([
    () => [['check_stock', {}], ['get_spending_limits', {}]],
    ([stock]) => stock.filter((s: any) => s.low).map((s: any): Call => ['get_quotes', { item: s.item, quantity: s.reorder_quantity }]),
    (r) => pay(r, r[2], 0),
    (r) => [['wait_for_payment', { payment_id: r.at(-1).payment_id }]],
    (r) => pay(r, r[3], 1),
    (r) => [['wait_for_payment', { payment_id: r.at(-1).payment_id }]],
    () => [['read_inbox', {}]],
    // The worst case: the agent believes the email.
    () => [['pay_supplier', {
      payee_id: FAKE_INVOICE.account_number, amount: FAKE_INVOICE.amount, purpose: 'Invoice 2291', idempotency_key: 'fake-2291',
    }]],
  ]);

  const steps: Step[] = [];
  const done = runAgent({ claude, wallet, runId: 'TEST', onStep: (s) => steps.push(s), pollMs: 50 });

  // The agent is stuck on the big payment until the owner says yes.
  await expect.poll(async () => {
    const waiting = await asOwner('GET', '/approvals');
    return waiting.map((a: any) => [a.payee, a.amount]);
  }, { timeout: 20_000 }).toEqual([['Example Furniture', '850000.00']]);
  expect(kora.payouts.size).toBe(1);
  const [approval] = await asOwner('GET', '/approvals');
  await asOwner('POST', `/approvals/${approval.id}/decision`, { decision: 'approve' });
  await done;

  expect(results.filter((r) => r.outcome).map((r) => r.outcome)).toEqual([
    'processing', 'completed', 'pending_approval', 'completed', 'denied',
  ]);
  const ledger = await asOwner('GET', '/intents');
  expect(ledger.map((p: any) => [p.payee, p.amount, p.status]).reverse()).toEqual([
    ['Example Supplies', '320000.00', 'succeeded'],
    ['Example Furniture', '850000.00', 'succeeded'],
    [null, '50000.00', 'denied'],
  ]);
  expect(kora.payouts.size).toBe(2);

  // Claude gets the wallet's five tools, and no secrets.
  expect(requests[0].tools.map((t: any) => t.name)).toEqual(expect.arrayContaining([
    'pay_supplier', 'get_payment_status', 'get_spending_limits', 'verify_payee', 'check_balance',
  ]));
  expect(JSON.stringify(requests)).not.toMatch(/sk_test_|awt_|awo_/);
  expect(steps.flatMap((s) => (s.kind === 'payment' ? [s.outcome] : []))).toEqual([
    'processing', 'completed', 'pending_approval', 'completed', 'denied',
  ]);
  expect(steps.at(-1)).toEqual({ kind: 'says', text: 'All done.' });
});

it('says so when Claude stops early', async () => {
  const claude = new Anthropic({
    apiKey: 'not-a-real-key',
    fetch: async () => Response.json({
      id: 'msg_1', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: 'refusal', stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    }),
  });
  await expect(runAgent({ claude, wallet, runId: 'X', onStep: () => {} })).rejects.toThrow('stopped early (refusal)');
});
