import { describe, expect, it } from 'vitest';
import type { PayoutRequest } from '@agent-wallet/provider';
import { MockFlutterwave } from '../src/mock';
import { FlutterwaveClient, parseTransferEvent } from '../src/index';

const reference = 'aw-9ee55786-2323-4760-98e2-6380c9cb3f67';
const theirs = `${reference}_PMCKDU_1`;
const request: PayoutRequest = {
  reference,
  amount: 32_000_000n,
  currency: 'NGN',
  bankCode: '044',
  accountNumber: '0690000031',
  accountName: 'OBI FOODS LTD',
  narration: 'Office chairs',
  customer: { name: 'Obi Foods', email: 'owner@example.com' },
};

type Answer = [httpStatus: number, body: unknown] | Error;

function client(answer?: Answer) {
  const calls: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = [];
  const flutterwave = new FlutterwaveClient({
    secretKey: 'FLWSECK_TEST-x',
    webhookHash: 'my-hash',
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({
        url, method: init.method!, headers: init.headers as Record<string, string>,
        body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
      });
      if (!answer) throw new Error('unexpected call');
      if (answer instanceof Error) throw answer;
      const [status, body] = answer;
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    }) as unknown as typeof fetch,
  });
  return { flutterwave, calls };
}
const success = (data: unknown): Answer => [200, { status: 'success', message: 'ok', data }];
const error = (status: number, message: string): Answer => [status, { status: 'error', message, data: null }];

it.each(['FLWSECK-secret-X', 'FLWPUBK_TEST-x', 'sk_test_x', ''])('refuses the key "%s", without repeating it', (secretKey) => {
  expect(() => new FlutterwaveClient({ secretKey })).toThrow(/^The Flutterwave secret key must start with FLWSECK_TEST-$/);
});

describe('payout', () => {
  it('sends whole naira, with the reference that makes a test transfer finish', async () => {
    const { flutterwave, calls } = client(success({ status: 'NEW' }));
    expect(await flutterwave.payout(request)).toEqual({ kind: 'accepted', status: 'processing' });
    expect(calls).toHaveLength(1);
    expect(`${calls[0]!.method} ${calls[0]!.url}`).toBe('POST https://api.flutterwave.com/v3/transfers');
    expect(calls[0]!.headers.authorization).toBe('Bearer FLWSECK_TEST-x');
    expect(calls[0]!.body).toEqual({
      account_bank: '044', account_number: '0690000031', amount: 320_000, currency: 'NGN', debit_currency: 'NGN',
      beneficiary_name: 'OBI FOODS LTD', narration: 'Office chairs', reference: theirs,
    });
  });

  it.each([
    ['another currency', { currency: 'GHS' }],
    ['kobo', { amount: 100_050n }],
    ['less than a naira', { amount: 50n }],
    ['nothing', { amount: 0n }],
    ['more than the field can hold', { amount: 214_748_364_800n }],
  ])('refuses %s without calling Flutterwave', async (_name, over) => {
    const { flutterwave, calls } = client();
    expect((await flutterwave.payout({ ...request, ...over })).kind).toBe('rejected');
    expect((await new MockFlutterwave().payout({ ...request, ...over })).kind).toBe('rejected');
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['a missing field', error(400, 'amount is required'), 'rejected'],
    ['any other 400, which may be a used reference', error(400, 'Something new'), 'unknown'],
    ['the same words on a 500', error(500, 'amount is required'), 'unknown'],
    ['a bad key', error(401, 'Authorization required'), 'unknown'],
    ['an error sent as a 200', error(200, 'Something new'), 'unknown'],
    ['a 503', error(503, 'An error occurred. Please contact support'), 'unknown'],
    ['a 502 HTML page', [502, '<html>'], 'unknown'],
    ['a timeout', new Error('timeout'), 'unknown'],
    ['a success with no status', success({}), 'unknown'],
  ] as [string, Answer, string][])('%s', async (_name, answer, kind) => {
    expect((await client(answer).flutterwave.payout(request)).kind).toBe(kind);
  });
});

describe('getPayout', () => {
  const found = (over: object = {}) => ({ reference: theirs, amount: 320_000, currency: 'NGN', status: 'SUCCESSFUL', ...over });

  it.each([
    ['SUCCESSFUL', 'success'], ['FAILED', 'failed'], ['NEW', 'processing'], ['PENDING', 'processing'],
    ['SOMETHING_NEW', 'processing'],
  ])('reads %s as %s', async (raw, status) => {
    const { flutterwave, calls } = client(success([found({ status: raw })]));
    expect(await flutterwave.getPayout(reference)).toEqual({ kind: 'found', status, amount: 32_000_000n, currency: 'NGN' });
    expect(calls[0]!.url).toBe(`https://api.flutterwave.com/v3/transfers?reference=${theirs}`);
  });

  it.each([
    ['an empty list', success([]), 'not_found'],
    ['only other transfers', success([found({ reference: 'someone-else' })]), 'unknown'],
    ['the reference twice', success([found(), found({ status: 'FAILED' })]), 'unknown'],
    ['no list', success(null), 'unknown'],
    ['an empty list with an error', [200, { status: 'error', message: 'x', data: [] }], 'unknown'],
    ['an amount we cannot read', success([found({ amount: '1,000' })]), 'unknown'],
    ['a 404', error(404, 'Not found'), 'unknown'],
    ['a 503', [503, 'down'], 'unknown'],
  ] as [string, Answer, string][])('%s', async (_name, answer, kind) => {
    expect((await client(answer).flutterwave.getPayout(reference)).kind).toBe(kind);
  });
});

it('looks up an account name, and does not mistake a blocked server or an outage for a bad account', async () => {
  const { flutterwave, calls } = client(success({ account_name: 'OBI FOODS LTD', account_number: '0690000031' }));
  expect(await flutterwave.resolveAccount('044', '0690000031')).toBe('OBI FOODS LTD');
  expect(calls[0]).toMatchObject({
    method: 'POST', url: 'https://api.flutterwave.com/v3/accounts/resolve',
    body: { account_number: '0690000031', account_bank: '044' },
  });
  const resolve = (answer: Answer) => client(answer).flutterwave.resolveAccount('044', '1');
  expect(await resolve(error(400, 'Sorry, that account number is invalid'))).toBeNull();
  for (const answer of [
    error(400, 'Please enable IP Whitelisting to access this account'), error(401, 'Authorization required'),
    error(500, 'Account resolve failed'),
  ]) {
    await expect(resolve(answer)).rejects.toThrow('could not check');
  }
});

it('reads the balance in kobo', async () => {
  const { flutterwave, calls } = client(success({ currency: 'NGN', available_balance: 48_717_450_884.01, ledger_balance: 1 }));
  expect(await flutterwave.availableBalance('NGN')).toBe(4_871_745_088_401n);
  expect(calls[0]!.url).toBe('https://api.flutterwave.com/v3/balances/NGN');
  const none = client(error(200, 'No wallet found for specified currency')).flutterwave;
  await expect(none.availableBalance('KES')).rejects.toThrow('no KES balance');
});

describe('webhooks', () => {
  const body = (over: object = {}, event = 'transfer.completed') =>
    JSON.stringify({ event, 'event.type': 'Transfer', data: { amount: 300, currency: 'NGN', reference: theirs, status: 'SUCCESSFUL', ...over } });

  it('needs the hash from the settings', () => {
    const { flutterwave } = client();
    expect(flutterwave.verifyWebhook(body(), 'my-hash')).toBe(true);
    for (const wrong of [undefined, '', 'my-has', 'other']) expect(flutterwave.verifyWebhook(body(), wrong)).toBe(false);
  });
  it('refuses every webhook when no hash is set', () => {
    const flutterwave = new FlutterwaveClient({ secretKey: 'FLWSECK_TEST-x' });
    for (const given of [undefined, '', 'undefined']) expect(flutterwave.verifyWebhook(body(), given)).toBe(false);
  });
  it('says its body is not signed', () => expect(client().flutterwave.signsWebhooks).toBe(false));

  it.each([['SUCCESSFUL', 'success'], ['FAILED', 'failed']])('reads %s, with our own reference', (raw, status) => {
    expect(parseTransferEvent(body({ status: raw }))).toEqual({ status, reference, amount: 30_000n, currency: 'NGN' });
  });
  it('ignores other events and unfinished transfers', () => {
    expect(parseTransferEvent(body({}, 'charge.completed'))).toBeNull();
    expect(parseTransferEvent(body({ status: 'PENDING' }))).toBeNull();
  });
});
