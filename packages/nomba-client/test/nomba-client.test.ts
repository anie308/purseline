import { describe, expect, it } from 'vitest';
import type { PayoutRequest } from '@agent-wallet/provider';
import { MockNomba } from '../src/mock';
import { NombaClient, parseTransferEvent } from '../src/index';

const reference = 'aw-9ee55786-2323-4760-98e2-6380c9cb3f67';
const request: PayoutRequest = {
  reference,
  amount: 250_050n,
  currency: 'NGN',
  bankCode: '058',
  accountNumber: '0554772814',
  accountName: 'OBI FOODS LTD',
  narration: 'Office chairs',
  customer: { name: 'Obi Foods', email: 'owner@example.com' },
};
const keys = { accountId: 'my-account', clientId: 'my-client', clientSecret: 'my-secret' };

type Answer = [httpStatus: number, body: unknown] | Error;
const success = (data: unknown, code = '00'): Answer => [200, { code, description: 'SUCCESS', status: true, data }];
const error = (status: number, description: string, message?: string): Answer =>
  [status, { code: String(status), description, message, status: false }];

/** Signs in, then gives each answer in turn and repeats the last one. */
function client(answers: Answer[] = [], signIn: () => Answer = () => success({ access_token: 'token' })) {
  const calls: { url: string; method: string; headers: Record<string, string>; body: any }[] = [];
  const signIns: typeof calls = [];
  const clock = { now: 0 };
  const nomba = new NombaClient({
    ...keys,
    webhookKey: 'my-key',
    now: () => clock.now,
    fetch: (async (url: string, init: RequestInit) => {
      const isSignIn = url.endsWith('/v1/auth/token/issue');
      (isSignIn ? signIns : calls).push({
        url, method: init.method!, headers: init.headers as Record<string, string>,
        body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
      });
      const answer = isSignIn ? signIn() : answers[Math.min(calls.length, answers.length) - 1];
      if (!answer) throw new Error('unexpected call');
      if (answer instanceof Error) throw answer;
      const [status, body] = answer;
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    }) as unknown as typeof fetch,
  });
  return { nomba, calls, signIns, clock };
}

it.each(['accountId', 'clientId', 'clientSecret'])('needs %s, and never repeats a secret', (missing) => {
  expect(() => new NombaClient({ ...keys, [missing]: '' })).toThrow(/^Nomba needs an account ID, a client ID and a client secret, all from its sandbox keys$/);
});

describe('signing in', () => {
  const balance = success({ amount: '281946.0', currency: 'NGN' });

  it('only ever talks to the sandbox', async () => {
    const { nomba, calls, signIns } = client([balance]);
    await nomba.availableBalance('NGN');
    for (const { url } of [...calls, ...signIns]) expect(url).toMatch(/^https:\/\/sandbox\.nomba\.com\//);
    expect(signIns[0]!.body).toEqual({ grant_type: 'client_credentials', client_id: 'my-client', client_secret: 'my-secret' });
    expect(calls[0]!.headers).toMatchObject({ authorization: 'Bearer token', accountId: 'my-account' });
  });

  it('shares one token until it is nearly over', async () => {
    const { nomba, signIns, clock } = client([balance]);
    await Promise.all([1, 2, 3].map(() => nomba.availableBalance('NGN')));
    clock.now = 24 * 60_000;
    await nomba.availableBalance('NGN');
    expect(signIns).toHaveLength(1);
    clock.now = 25 * 60_000;
    await nomba.availableBalance('NGN');
    expect(signIns).toHaveLength(2);
  });

  it('signs in again once after a 401, and sends the same reference', async () => {
    const { nomba, calls, signIns } = client([error(401, 'Unauthorized'), success({ status: 'SUCCESS' })]);
    expect(await nomba.payout(request)).toEqual({ kind: 'accepted', status: 'success' });
    expect(signIns).toHaveLength(2);
    expect(calls.map((call) => call.body.merchantTxRef)).toEqual([reference, reference]);
  });

  it('gives up after a second 401', async () => {
    const { nomba, calls } = client([error(401, 'Unauthorized')]);
    expect((await nomba.payout(request)).kind).toBe('unknown');
    expect(calls).toHaveLength(2);
  });

  it('rejects a payout it could not sign in for, because nothing was sent, then recovers', async () => {
    let answer: Answer = error(401, 'Unauthorized');
    const { nomba, calls } = client([success({ status: 'SUCCESS' })], () => answer);
    expect(await nomba.payout(request)).toEqual({
      kind: 'rejected', message: 'Could not sign in to Nomba (Unauthorized). Nothing was sent.',
    });
    answer = new Error('timeout');
    expect((await nomba.payout(request)).kind).toBe('rejected');
    expect((await nomba.getPayout(reference)).kind).toBe('unknown');
    expect(calls).toHaveLength(0);
    answer = success({ access_token: 'token' });
    expect((await nomba.payout(request)).kind).toBe('accepted');
  });
});

describe('payout', () => {
  it('sends naira, with our own reference', async () => {
    const { nomba, calls } = client([success({ status: 'PENDING_BILLING' }, '200')]);
    expect(await nomba.payout(request)).toEqual({ kind: 'accepted', status: 'processing' });
    expect(calls).toHaveLength(1);
    expect(`${calls[0]!.method} ${calls[0]!.url}`).toBe('POST https://sandbox.nomba.com/v2/transfers/bank');
    expect(calls[0]!.body).toEqual({
      amount: 2500.5, accountNumber: '0554772814', accountName: 'OBI FOODS LTD', bankCode: '058',
      merchantTxRef: reference, senderName: 'Obi Foods', narration: 'Office chairs',
    });
  });

  it.each([['another currency', { currency: 'GHS' }], ['nothing', { amount: 0n }]])(
    'refuses %s without calling Nomba', async (_name, over) => {
      const { nomba, calls, signIns } = client();
      expect((await nomba.payout({ ...request, ...over })).kind).toBe('rejected');
      expect((await new MockNomba().payout({ ...request, ...over })).kind).toBe('rejected');
      expect([...calls, ...signIns]).toHaveLength(0);
    },
  );

  it.each([
    ['a 201, as documented', [201, {
      code: '201', description: 'PROCESSING', message: 'Unable to process response, please rely on web hook', status: false,
      data: { status: 'PENDING_BILLING' },
    }], 'accepted'],
    ['too little money', error(400, 'INSUFFICIENT_BALANCE', 'Insufficient fund'), 'rejected'],
    ['a used reference', error(400, 'FAILED', 'Unable to create a suspected duplicate transaction, please try again later'), 'unknown'],
    ['any other 400', error(400, 'BAD_REQUEST'), 'unknown'],
    ['the same words on a 500', error(500, 'INSUFFICIENT_BALANCE'), 'unknown'],
    ['too many requests', [429, { code: '429', description: 'Too many requests. Please slow down.', data: null }], 'unknown'],
    ['an error sent as a 200', [200, { code: '400', description: 'FAILED' }], 'unknown'],
    ['a 502 HTML page', [502, '<html>'], 'unknown'],
    ['a timeout', new Error('timeout'), 'unknown'],
    ['a success with no status', success({}), 'unknown'],
  ] as [string, Answer, string][])('%s', async (_name, answer, kind) => {
    expect((await client([answer]).nomba.payout(request)).kind).toBe(kind);
  });

  it('tells the owner about a status that needs Nomba support', async () => {
    const { nomba } = client([success({ status: 'CANCELLED' })]);
    expect(await nomba.payout(request)).toEqual({ kind: 'accepted', status: 'processing', note: 'Nomba status: CANCELLED' });
  });
});

describe('getPayout', () => {
  const found = (over: object = {}) => ({ merchantTxRef: reference, type: 'transfer', amount: 2500.5, status: 'SUCCESS', ...over });

  it.each([
    ['SUCCESS', 'success'], ['success', 'success'], ['REFUND', 'reversed'], ['PENDING_BILLING', 'processing'],
    ['NEW', 'processing'], ['PAYMENT_FAILED', 'processing'], ['REVERSED_BY_VENDOR', 'processing'],
    ['CANCELLED', 'processing'], ['SOMETHING_NEW', 'processing'],
  ])('reads %s as %s', async (raw, status) => {
    const { nomba, calls } = client([success(found({ status: raw }))]);
    expect(await nomba.getPayout(reference)).toEqual({ kind: 'found', status, amount: 250_050n, currency: 'NGN' });
    expect(calls[0]!.url).toBe(`https://sandbox.nomba.com/v1/transactions/accounts/single?merchantTxRef=${reference}`);
  });

  it.each([
    ['the reference inside meta', success(found({ merchantTxRef: undefined, meta: { merchantTxRef: reference } })), 'found'],
    ['no record', error(404, 'Record not found'), 'not_found'],
    ['a 404 for some other reason', error(404, 'No such page'), 'unknown'],
    ['a 404 about the account, as the sandbox sends', error(404, 'Client record not found or client has been suspended'), 'unknown'],
    ['another transfer', success(found({ merchantTxRef: 'other' })), 'unknown'],
    ['no reference', success(found({ merchantTxRef: undefined })), 'unknown'],
    ['something that is not a transfer', success(found({ type: 'withdrawal' })), 'unknown'],
    ['no data', success(null), 'unknown'],
    ['an amount we cannot read', success(found({ amount: '1,000' })), 'unknown'],
    ['a 500', error(500, 'Server error'), 'unknown'],
  ] as [string, Answer, string][])('%s', async (_name, answer, kind) => {
    expect((await client([answer]).nomba.getPayout(reference)).kind).toBe(kind);
  });
});

it('looks up an account name, and does not mistake an outage for a bad account', async () => {
  const { nomba, calls } = client([success({ accountNumber: '0554772814', accountName: 'OBI FOODS LTD' })]);
  expect(await nomba.resolveAccount('058', '0554772814')).toBe('OBI FOODS LTD');
  expect(calls[0]).toMatchObject({
    method: 'POST', url: 'https://sandbox.nomba.com/v1/transfers/bank/lookup',
    body: { accountNumber: '0554772814', bankCode: '058' },
  });
  const resolve = (answer: Answer) => client([answer]).nomba.resolveAccount('058', '1');
  expect(await resolve(error(404, 'Account not found'))).toBeNull();
  expect(await resolve(error(400, 'ACCOUNT_NOT_FOUND'))).toBeNull();
  for (const answer of [error(400, 'Request failed.'), error(403, 'Forbidden'), error(500, 'Bank is down')]) {
    await expect(resolve(answer)).rejects.toThrow('could not check');
  }
});

it('reads the balance in kobo', async () => {
  const { nomba, calls } = client([success({ amount: '281946.5', currency: 'NGN' })]);
  expect(await nomba.availableBalance('NGN')).toBe(28_194_650n);
  expect(calls[0]!.url).toBe('https://sandbox.nomba.com/v1/accounts/balance');
  await expect(nomba.availableBalance('KES')).rejects.toThrow('no KES balance');
});

describe('webhooks', () => {
  // The worked example in Nomba's webhook docs, with its sample key and signature.
  const time = '2025-09-29T10:51:44Z';
  const sample = JSON.stringify({
    event_type: 'payment_success', requestId: '9d3b6f1e-2c4a-4e8b-a7d5-1f0c3e9b8a26',
    data: {
      merchant: { walletId: '66f2a91c4be7d3a5c1e08b47', walletBalance: 6052, userId: '3c8e1f72-5a9d-4b16-8e2f-7d4c0a9b6e53' },
      transaction: {
        transactionId: 'API-VACT_TRA-3C8E1-a4f7c2d9-6b1e-4f38-9c5a-2e8d7b0f1c64', type: 'vact_transfer', time,
        responseCode: '', transactionAmount: 10,
      },
    },
  });
  const signature = 'q30yFZDyykoymBf9+mt1wz5UAuLk57raPGPHlGzIv00=';
  const at = (value?: string) => (name: string) => (name === 'nomba-timestamp' ? value : undefined);
  const nomba = new NombaClient({ ...keys, webhookKey: 'SampleSignatureKey123' });

  it('accepts the signature from the docs', () => expect(nomba.verifyWebhook(sample, signature, at(time))).toBe(true));
  it('refuses anything else', () => {
    expect(nomba.verifyWebhook(sample, undefined, at(time))).toBe(false);
    expect(nomba.verifyWebhook(sample, 'guess', at(time))).toBe(false);
    expect(nomba.verifyWebhook(sample, signature, at('2025-09-29T10:51:45Z'))).toBe(false);
    expect(nomba.verifyWebhook(sample, signature, at())).toBe(false);
    expect(nomba.verifyWebhook(sample, signature)).toBe(false);
    expect(nomba.verifyWebhook(sample.replace('payment_success', 'payout_success'), signature, at(time))).toBe(false);
    expect(nomba.verifyWebhook('not json', signature, at(time))).toBe(false);
    expect(new NombaClient(keys).verifyWebhook(sample, signature, at(time))).toBe(false); // no key set
  });
  it('is not believed, because the amount and reference are not signed', () => {
    const changed = sample.replace('"transactionAmount":10', '"transactionAmount":99,"merchantTxRef":"other"');
    expect(changed).not.toBe(sample);
    expect(nomba.verifyWebhook(changed, signature, at(time))).toBe(true);
    expect(nomba.signsWebhooks).toBe(false);
  });

  const body = (event_type: string, over: object = {}) => JSON.stringify({
    event_type, data: { transaction: { type: 'transfer', merchantTxRef: reference, transactionAmount: 50, ...over } },
  });
  it.each([['payout_success', 'success'], ['payout_refund', 'reversed']])('reads %s as %s', (event, status) => {
    expect(parseTransferEvent(body(event))).toEqual({ status, reference, amount: 5_000n, currency: 'NGN' });
  });
  it('ignores failures Nomba may retry, other events and bill payments', () => {
    for (const event of ['payout_failed', 'payment_success', 'payment_reversal']) expect(parseTransferEvent(body(event))).toBeNull();
    expect(parseTransferEvent(body('payout_success', { type: 'electricity' }))).toBeNull();
    expect(parseTransferEvent(body('payout_success', { merchantTxRef: undefined }))).toBeNull();
  });
});

it('the mock follows the published test accounts', async () => {
  const mock = new MockNomba();
  expect((await mock.payout({ ...request, accountNumber: '0000000451' })).kind).toBe('rejected');
  await mock.payout({ ...request, accountNumber: '0000000202' });
  const { rawBody, signature } = mock.settle(reference);
  expect(mock.verifyWebhook(rawBody, signature)).toBe(true);
  expect(mock.parseWebhook(rawBody)).toMatchObject({ status: 'reversed', reference, amount: 250_050n });
});
