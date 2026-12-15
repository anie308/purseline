import { describe, expect, it } from 'vitest';
import type { PayoutRequest } from '@agent-wallet/provider';
import { parseTransferEvent, PaystackClient, signBody, verifySignature } from '../src/index';

const reference = 'aw-9ee55786-2323-4760-98e2-6380c9cb3f67';
const request: PayoutRequest = {
  reference,
  amount: 32_000_050n,
  currency: 'NGN',
  bankCode: '033',
  accountNumber: '0000000000',
  accountName: 'OBI FOODS LTD',
  narration: 'Office chairs',
  customer: { name: 'Obi Foods', email: 'owner@example.com' },
};

type Answer = [httpStatus: number, body: unknown] | Error;
const RECIPIENT: Answer = [201, { status: true, message: 'ok', data: { recipient_code: 'RCP_1' } }];

/** Answers each call in turn. */
function client(...answers: Answer[]) {
  const calls: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = [];
  const paystack = new PaystackClient({
    secretKey: 'sk_test_x',
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({
        url, method: init.method!, headers: init.headers as Record<string, string>,
        body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
      });
      const answer = answers[calls.length - 1];
      if (!answer) throw new Error('unexpected call');
      if (answer instanceof Error) throw answer;
      const [status, body] = answer;
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    }) as unknown as typeof fetch,
  });
  return { paystack, calls };
}

it.each(['sk_live_secret', 'pk_test_x', ''])('refuses the key "%s", without repeating it', (secretKey) => {
  expect(() => new PaystackClient({ secretKey })).toThrow(/^The Paystack secret key must start with sk_test_$/);
});

describe('payout', () => {
  it('saves the recipient, then sends whole kobo to it', async () => {
    const { paystack, calls } = client(RECIPIENT, [200, { status: true, data: { status: 'pending' } }]);
    expect(await paystack.payout(request)).toEqual({ kind: 'accepted', status: 'processing' });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST https://api.paystack.co/transferrecipient', 'POST https://api.paystack.co/transfer',
    ]);
    expect(calls[1]!.headers.authorization).toBe('Bearer sk_test_x');
    expect(calls[0]!.body).toEqual({
      type: 'nuban', name: 'OBI FOODS LTD', account_number: '0000000000', bank_code: '033', currency: 'NGN',
    });
    expect(calls[1]!.body).toEqual({
      source: 'balance', amount: 32_000_050, currency: 'NGN', recipient: 'RCP_1', reference, reason: 'Office chairs',
    });
  });

  it.each([
    ['an error', [400, { status: false, message: 'Account number is invalid' }]],
    ['a timeout', new Error('timeout')],
    ['an HTML page', [502, '<html>']],
    ['no code', [201, { status: true, data: {} }]],
  ] as [string, Answer][])('never sends the transfer when the recipient step gives %s', async (_name, answer) => {
    const { paystack, calls } = client(answer);
    expect((await paystack.payout(request)).kind).toBe('rejected');
    expect(calls).toHaveLength(1);
  });

  it('refuses other currencies without calling Paystack', async () => {
    const { paystack, calls } = client();
    expect((await paystack.payout({ ...request, currency: 'GHS' })).kind).toBe('rejected');
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['not enough money', [400, { status: false, message: 'Your balance is not enough to fulfill this request' }], 'rejected'],
    ['an unregistered business', [400, { status: false, message: 'You cannot initiate third party payouts as a starter business' }], 'rejected'],
    ['a used reference', [400, { status: false, message: 'Please provide a unique reference. Reference already exists on a transfer' }], 'unknown'],
    ['an unfamiliar 400', [400, { status: false, message: 'Something new' }], 'unknown'],
    ['a known message on a 500', [500, { status: false, message: 'Recipient specified is invalid' }], 'unknown'],
    ['a bad key', [401, { status: false, message: 'Invalid key' }], 'unknown'],
    ['a 502 HTML page', [502, '<html>'], 'unknown'],
    ['a timeout', new Error('timeout'), 'unknown'],
    ['a success with no status', [200, { status: true, data: {} }], 'unknown'],
  ] as [string, Answer, string][])('%s', async (_name, answer, kind) => {
    expect((await client(RECIPIENT, answer).paystack.payout(request)).kind).toBe(kind);
  });

  it('tells the owner when Paystack wants a one-time code', async () => {
    const { paystack } = client(RECIPIENT, [200, { status: true, data: { status: 'otp' } }]);
    expect(await paystack.payout(request)).toMatchObject({ status: 'processing', note: expect.stringContaining('one-time code') });
  });
});

describe('getPayout', () => {
  const found = (over: object): Answer => [200, { status: true, data: { reference, amount: 32_000_050, currency: 'NGN', status: 'success', ...over } }];

  it.each([
    ['success', 'success'], ['failed', 'failed'], ['reversed', 'reversed'],
    ['pending', 'processing'], ['otp', 'processing'], ['received', 'processing'],
    ['abandoned', 'processing'], ['blocked', 'processing'], ['rejected', 'processing'], ['something-new', 'processing'],
  ])('reads %s as %s', async (raw, status) => {
    expect(await client(found({ status: raw })).paystack.getPayout(reference)).toEqual({
      kind: 'found', status, amount: 32_000_050n, currency: 'NGN',
    });
  });

  it.each([
    ['a missing transfer', [404, { status: false, message: 'Transfer not found' }], 'not_found'],
    ['an unrelated 404', [404, { status: false, message: 'Route not found' }], 'unknown'],
    ['the same words on a 500', [500, { status: false, message: 'Transfer not found' }], 'unknown'],
    ['another transfer', found({ reference: 'someone-else' }), 'unknown'],
    ['an amount that is not whole kobo', found({ amount: 320000.5 }), 'unknown'],
    ['an amount as text', found({ amount: '32000050' }), 'unknown'],
    ['a 503', [503, 'down'], 'unknown'],
  ] as [string, Answer, string][])('%s', async (_name, answer, kind) => {
    expect((await client(answer).paystack.getPayout(reference)).kind).toBe(kind);
  });
});

it('looks up an account name, and does not mistake an outage for a bad account', async () => {
  const { paystack, calls } = client([200, { status: true, data: { account_name: 'OBI FOODS LTD' } }]);
  expect(await paystack.resolveAccount('033', '0000000000')).toBe('OBI FOODS LTD');
  expect(calls[0]!.url).toBe('https://api.paystack.co/bank/resolve?account_number=0000000000&bank_code=033');
  for (const message of ['Cannot resolve account', 'Account number is invalid', 'Bank code is invalid']) {
    expect(await client([422, { status: false, message }]).paystack.resolveAccount('033', '1')).toBeNull();
  }
  await expect(client([401, { message: 'Invalid key' }]).paystack.resolveAccount('033', '1')).rejects.toThrow('could not check');
  await expect(client([503, { message: 'Cannot resolve account' }]).paystack.resolveAccount('033', '1')).rejects.toThrow('could not check');
});

it('reads the balance in kobo', async () => {
  const balances: Answer = [200, { status: true, data: [{ currency: 'GHS', balance: 5 }, { currency: 'NGN', balance: 40_030_090 }] }];
  expect(await client(balances).paystack.availableBalance('NGN')).toBe(40_030_090n);
  await expect(client(balances).paystack.availableBalance('KES')).rejects.toThrow('no KES balance');
});

describe('webhooks', () => {
  const body = (event: string) => JSON.stringify({ event, data: { amount: 30_000, currency: 'NGN', reference, status: 'success' } });
  const rawBody = body('transfer.success');
  const signature = signBody(rawBody, 'sk_test_x');

  it('accepts a good signature', () => expect(verifySignature(rawBody, signature, 'sk_test_x')).toBe(true));
  it.each([
    ['a changed amount', rawBody.replace('30000', '30001'), signature],
    ['a changed event name', body('transfer.failed'), signature],
    ['a missing signature', rawBody, undefined],
    ['a short signature', rawBody, 'abc'],
  ])('rejects %s', (_name, raw, sig) => expect(verifySignature(raw, sig, 'sk_test_x')).toBe(false));

  it.each(['success', 'failed', 'reversed'])('reads transfer.%s', (status) => {
    expect(parseTransferEvent(body(`transfer.${status}`))).toEqual({ status, reference, amount: 30_000n, currency: 'NGN' });
  });
  it.each(['charge.success', 'toString'])('ignores %s', (event) => expect(parseTransferEvent(body(event))).toBeNull());
});
