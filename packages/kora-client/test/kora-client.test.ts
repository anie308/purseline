import { describe, expect, it } from 'vitest';
import { KoraClient, parseTransferEvent, signData, toMajor, toMinor, verifySignature, type PayoutRequest } from '../src/index';

const request: PayoutRequest = {
  reference: 'aw-12345',
  amount: 32_000_050n,
  currency: 'NGN',
  bankCode: '033',
  accountNumber: '0000000000',
  narration: 'Office chairs',
  customer: { name: 'Obi Foods', email: 'owner@example.com' },
};

function client(httpStatus: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const kora = new KoraClient({
    secretKey: 'sk_test_x',
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (body instanceof Error) throw body;
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: httpStatus });
    }) as unknown as typeof fetch,
  });
  return { kora, calls };
}

it.each([
  ['test', 'sk_live_x'], ['test', 'pk_test_x'], ['test', ''],
  ['live', 'sk_test_x'], ['live', 'pk_live_x'], ['live', ''],
] as const)('in %s mode, refuses the key "%s"', (mode, secretKey) => {
  expect(() => new KoraClient({ secretKey, mode })).toThrow(`must start with sk_${mode}_`);
});

it('is in test mode unless live is asked for', () => {
  expect(new KoraClient({ secretKey: 'sk_test_x' }).mode).toBe('test');
  expect(() => new KoraClient({ secretKey: 'sk_live_x' })).toThrow();
  expect(new KoraClient({ secretKey: 'sk_live_x', mode: 'live' }).mode).toBe('live');
});

describe('payout', () => {
  it('sends the documented request', async () => {
    const { kora, calls } = client(200, { status: true, data: { status: 'processing' } });
    expect(await kora.payout(request)).toEqual({ kind: 'accepted', status: 'processing' });
    expect(calls[0]?.url).toBe('https://api.korapay.com/merchant/api/v1/transactions/disburse');
    expect((calls[0]?.init.headers as Record<string, string>).authorization).toBe('Bearer sk_test_x');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      reference: 'aw-12345',
      destination: {
        type: 'bank_account',
        amount: 320000.5,
        currency: 'NGN',
        narration: 'Office chairs',
        bank_account: { bank: '033', account: '0000000000' },
        customer: { name: 'Obi Foods', email: 'owner@example.com' },
      },
    });
  });

  it.each([
    ['a known pre-payout error', 400, { status: false, message: 'Invalid account.' }, 'rejected'],
    ['not enough funds', 400, { status: false, message: 'Insufficient funds in disbursement wallet' }, 'rejected'],
    ['a duplicate reference', 400, { status: false, message: 'Duplicate Transaction Reference. Please use a unique reference' }, 'unknown'],
    ['an unfamiliar 400', 400, { status: false, message: 'Something new' }, 'unknown'],
    ['a known message on a 500', 500, { status: false, message: 'Invalid account.' }, 'unknown'],
    ['a 502 HTML page', 502, '<html>', 'unknown'],
    ['a timeout', 0, new Error('timeout'), 'unknown'],
    ['a success with no status', 200, { status: true, data: {} }, 'unknown'],
  ])('%s', async (_name, httpStatus, body, kind) => {
    expect((await client(httpStatus, body).kora.payout(request)).kind).toBe(kind);
  });
});

describe('getPayout', () => {
  it.each([
    ['found', 200, { status: true, data: { status: 'success', amount: '320000.50', currency: 'NGN' } }, 'found'],
    ['not found', 404, { status: false, message: 'Transaction not found' }, 'not_found'],
    ['an unrelated 404', 404, { status: false, message: 'Route not found' }, 'unknown'],
    ['a 503', 503, 'down', 'unknown'],
  ])('%s', async (_name, httpStatus, body, kind) => {
    expect((await client(httpStatus, body).kora.getPayout('aw-12345')).kind).toBe(kind);
  });
});

it('does not mistake a Kora outage for an unresolvable account', async () => {
  await expect(client(503, { message: 'down' }).kora.resolveAccount('033', '1', 'NGN')).rejects.toThrow('could not check');
  await expect(client(401, { message: 'Invalid key' }).kora.resolveAccount('033', '1', 'NGN')).rejects.toThrow('could not check');
  for (const [status, body] of [
    [400, { message: 'Unable to resolve bank account.' }],
    // These three were seen in the live sandbox on 2026-12-15.
    [400, { message: "We couldn't find this bank account. Please check the details and try again.", data: { code: 'AA027' } }],
    [404, { message: 'Invalid bank provided.', data: null }],
    [422, { message: 'One or more fields are invalid.', data: { account: { message: 'too short' } } }],
  ] as const) {
    expect(await client(status, body).kora.resolveAccount('033', '1', 'NGN'), body.message).toBeNull();
  }
});

it('reads the balance in kobo', async () => {
  const { kora } = client(200, { status: true, data: { NGN: { available_balance: 400300.9 } } });
  expect(await kora.availableBalance('NGN')).toBe(40_030_090n);
});

describe('money', () => {
  it.each([[0, 0n], [150.99, 15_099n], ['100.00', 10_000n], [0.1, 10n], ['1.5', 150n]])('%s', (major, minor) => {
    expect(toMinor(major)).toBe(minor);
  });
  it.each(['1.234', '-1', 'abc', '', null, undefined, NaN])('rejects %s', (bad) => {
    expect(() => toMinor(bad)).toThrow(RangeError);
  });
  it('round-trips', () => expect(toMinor(toMajor(123_456_789n))).toBe(123_456_789n));
});

describe('webhooks', () => {
  const data = { fee: 15, amount: 150.99, status: 'success', currency: 'NGN', reference: 'Z78EYMAUBQ5' };
  const rawBody = JSON.stringify({ event: 'transfer.success', data });
  const signature = signData(data, 'sk_test_x');

  it('accepts a good signature', () => expect(verifySignature(rawBody, signature, 'sk_test_x')).toBe(true));
  it.each([
    ['tampered amount', rawBody.replace('150.99', '151.99'), signature],
    ['missing signature', rawBody, undefined],
    ['short signature', rawBody, 'abc'],
    ['not JSON', 'nope', signature],
    ['no data', '{}', signature],
    ['null', 'null', signature],
  ])('rejects: %s', (_name, body, sig) => expect(verifySignature(body, sig, 'sk_test_x')).toBe(false));

  it('parses a payout event', () => {
    expect(parseTransferEvent(rawBody)).toEqual({
      event: 'transfer.success', reference: 'Z78EYMAUBQ5', amount: 15_099n, currency: 'NGN',
    });
  });
  it('ignores other events', () => expect(parseTransferEvent('{"event":"charge.success","data":{}}')).toBeNull());
  it('rejects a swapped event name, which the signature does not cover', () => {
    const swapped = rawBody.replace('transfer.success', 'transfer.failed');
    expect(verifySignature(swapped, signature, 'sk_test_x')).toBe(true);
    expect(() => parseTransferEvent(swapped)).toThrow('does not match');
  });
});
