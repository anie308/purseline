import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { DataSource } from 'typeorm';
import { MockKora } from '@agent-wallet/kora-client/mock';
import { MockFlutterwave } from '@agent-wallet/flutterwave-client/mock';
import { NombaClient, sign } from '@agent-wallet/nomba-client';
import { MockNomba } from '@agent-wallet/nomba-client/mock';
import { MockPaystack } from '@agent-wallet/paystack-client/mock';
import { Providers } from '@agent-wallet/provider';
import type { Policy } from '@agent-wallet/policy-engine';
import {
  balances, createDataSource, findBrokenAuditEvent, one, OwnerService, PaymentsService, sql,
  type ApprovalNotice, type PaymentRequest,
} from '../src/index';

const naira = (n: number) => BigInt(n) * 100n;
const START = new Date('2026-12-11T11:00:00Z');

let db: DataSource;
let kora: MockKora;
let paystack: MockPaystack;
let clock: Date;
let notices: ApprovalNotice[];
let owner: OwnerService;
let payments: PaymentsService;

beforeAll(async () => {
  db = await createDataSource(inject('databaseUrl')).initialize();
  await db.runMigrations();
  // Open every pooled connection now, so the concurrency tests really run at once.
  await Promise.all(Array.from({ length: 10 }, () => db.query('SELECT pg_sleep(0.2)')));
});
afterAll(() => db?.destroy());

beforeEach(() => {
  kora = new MockKora();
  paystack = new MockPaystack();
  clock = new Date(START);
  notices = [];
  owner = new OwnerService(db, new Providers(kora), () => clock);
  payments = new PaymentsService({
    db, providers: new Providers(kora), now: () => clock,
    notifyOwner: async (notice) => void notices.push(notice),
  });
});

// Checked after every test: the ledger agrees with the payments, and the audit chain is intact.
afterEach(async () => {
  const wrong = await sql(db.manager, `
    SELECT i.id, i.status, i.amount,
      coalesce(sum(l.debit - l.credit) FILTER (WHERE l.account = 'reserved'), 0) AS reserved,
      coalesce(sum(l.debit - l.credit) FILTER (WHERE l.account = 'spent'), 0) AS spent
    FROM payment_intents i LEFT JOIN ledger_entries l ON l.intent_id = i.id GROUP BY i.id
    HAVING coalesce(sum(l.debit - l.credit) FILTER (WHERE l.account = 'reserved'), 0)
             <> CASE WHEN i.status IN ('approved', 'processing') THEN i.amount ELSE 0 END
        OR coalesce(sum(l.debit - l.credit) FILTER (WHERE l.account = 'spent'), 0)
             <> CASE WHEN i.status = 'succeeded' THEN i.amount ELSE 0 END`);
  expect(wrong).toEqual([]);
  expect(await findBrokenAuditEvent(db.manager)).toBeNull();
});

const later = (minutes: number) => { clock = new Date(clock.getTime() + minutes * 60_000); };

async function setup(policy: Partial<Policy> = {}, bankCode = '033') {
  const { id: ownerId } = await owner.createOwner('Made-up Office Supplies', 'owner@example.com');
  const agent = await owner.createAgent(ownerId, 'procurement');
  const limits = {
    currency: 'NGN', perTxnCap: naira(1_000_000), dailyBudget: naira(2_000_000), monthlyBudget: naira(10_000_000),
    approvalThreshold: naira(500_000), maxTxnsPerHour: 100, ...policy,
  };
  await owner.setPolicy(ownerId, agent.id, limits);
  const payee = await owner.addPayee(ownerId, { name: 'Obi Foods', bankCode, accountNumber: '0000000000', currency: 'NGN' });
  await owner.allowPayee(ownerId, payee.id);
  const request = (amount: number, over: Partial<PaymentRequest> = {}): PaymentRequest => ({
    payeeId: payee.id, amount: naira(amount), currency: 'NGN', purpose: 'Office chairs', idempotencyKey: randomUUID(), ...over,
  });
  return {
    ownerId, agentId: agent.id, payeeId: payee.id, limits, request,
    pay: (amount: number, over: Partial<PaymentRequest> = {}) => payments.requestPayment(agent.id, request(amount, over)),
    status: async (id: string) => (await payments.getPayment(agent.id, id)).status,
    money: () => balances(db.manager, agent.id),
  };
}
const deliver = (provider: string, sent: { rawBody: string; signature: string }) =>
  payments.handleWebhook(provider, sent.rawBody, (name) => (/^(x-(korapay|paystack)-signature|verif-hash|nomba-signature)$/.test(name) ? sent.signature : undefined));
const webhook = (intentId: string) => deliver('kora', kora.settle(`aw-${intentId}`));
const actions = async (agentId: string) =>
  (await sql(db.manager, 'SELECT action FROM audit_events WHERE agent_id = $1 ORDER BY id', [agentId])).map((r) => r.action);

describe('the primary demo', () => {
  it('pays, holds for approval, and denies an unknown account', async () => {
    const s = await setup();

    const first = await s.pay(320_000);
    expect(first.status).toBe('processing');
    await webhook(first.intentId);
    expect(await s.status(first.intentId)).toBe('succeeded');

    const second = await s.pay(850_000);
    expect(second.status).toBe('held');
    expect(kora.payoutCalls).toBe(1);
    expect(JSON.stringify(second)).not.toContain(notices[0]!.token);
    expect((await payments.decideApprovalByToken(notices[0]!.token, 'approve')).status).toBe('processing');
    await webhook(second.intentId);
    expect(await s.status(second.intentId)).toBe('succeeded');

    const third = await s.pay(50_000, { payeeId: 'account-from-a-fake-invoice' });
    expect(third.status).toBe('denied');
    expect(third.reasons[0]!.code).toBe('PAYEE_UNKNOWN');

    expect(await s.money()).toEqual({ reserved: 0n, spent: naira(1_170_000) });
    expect(kora.payouts.size).toBe(2);
    const payouts = [...kora.payouts.values()].map((p) => p.request.amount);
    expect(payouts).toEqual([naira(320_000), naira(850_000)]);
  });
});

describe('an agent cannot go over its limits', () => {
  it('when 30 requests arrive at once', async () => {
    const s = await setup({ dailyBudget: naira(300_000) });
    const results = await Promise.all(Array.from({ length: 30 }, () => s.pay(100_000)));
    expect(results.filter((r) => r.status === 'processing')).toHaveLength(3);
    expect(results.filter((r) => r.status === 'denied')).toHaveLength(27);
    expect(kora.payouts.size).toBe(3);
    expect(await s.money()).toEqual({ reserved: naira(300_000), spent: 0n });
  });

  it('when several held payments are approved at once', async () => {
    const s = await setup({ dailyBudget: naira(2_000_000) });
    await Promise.all(Array.from({ length: 5 }, () => s.pay(800_000)));
    expect(notices).toHaveLength(5);
    const results = await Promise.all(notices.map((n) => payments.decideApproval(s.ownerId, n.approvalId, 'approve')));
    expect(results.filter((r) => r.status === 'processing')).toHaveLength(2);
    expect(kora.payouts.size).toBe(2);
  });

  it('when its hourly limit is hit at once', async () => {
    const s = await setup({ maxTxnsPerHour: 3 });
    const results = await Promise.all(Array.from({ length: 10 }, () => s.pay(1_000)));
    expect(results.filter((r) => r.status === 'processing')).toHaveLength(3);
    later(61);
    expect((await s.pay(1_000)).status).toBe('processing');
  });

  it('and two agents working at once do not block each other', async () => {
    const [a, b] = [await setup(), await setup()];
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).pay(1_000)));
    expect(results.every((r) => r.status === 'processing')).toBe(true);
  });

  it('and the daily budget resets at midnight in Lagos, not UTC', async () => {
    const s = await setup({ dailyBudget: naira(100_000) });
    clock = new Date('2026-12-11T22:59:00Z'); // 23:59 in Lagos
    expect((await s.pay(100_000)).status).toBe('processing');
    expect((await s.pay(1)).status).toBe('denied');
    clock = new Date('2026-12-11T23:00:00Z'); // 00:00 in Lagos
    expect((await s.pay(100_000)).status).toBe('processing');
  });

  it("and cannot use another owner's payee", async () => {
    const [mine, theirs] = [await setup(), await setup()];
    expect((await mine.pay(1_000, { payeeId: theirs.payeeId })).reasons[0]!.code).toBe('PAYEE_UNKNOWN');
  });

  it('and a failed payment gives its budget back', async () => {
    const s = await setup({ dailyBudget: naira(100_000) }, '035');
    const first = await s.pay(100_000);
    expect((await s.pay(100_000)).status).toBe('denied');
    await webhook(first.intentId);
    expect(await s.status(first.intentId)).toBe('failed');
    expect((await s.pay(100_000)).status).toBe('processing');
  });
});

describe('nothing is paid twice', () => {
  it('when the same tool call is retried, even at once', async () => {
    const s = await setup();
    const request = s.request(100_000);
    const results = await Promise.all(Array.from({ length: 10 }, () => payments.requestPayment(s.agentId, request)));
    expect(new Set(results.map((r) => r.intentId)).size).toBe(1);
    expect(kora.payoutCalls).toBe(1);
  });

  it('and a key cannot be reused for a different payment', async () => {
    const s = await setup();
    await s.pay(1_000, { idempotencyKey: 'same' });
    await expect(s.pay(2_000, { idempotencyKey: 'same' })).rejects.toThrow('different payment');
  });

  it('when a webhook is replayed, even at once', async () => {
    const s = await setup();
    const { intentId } = await s.pay(100_000);
    const { rawBody, signature } = kora.settle(`aw-${intentId}`);
    const results = await Promise.all(Array.from({ length: 5 }, () => deliver('kora', { rawBody, signature })));
    expect(results.filter((r) => r === 'applied')).toHaveLength(1);
    expect(await s.money()).toEqual({ reserved: 0n, spent: naira(100_000) });
  });

  it('when Approve is tapped several times at once', async () => {
    const s = await setup();
    await s.pay(850_000);
    const taps = await Promise.allSettled(
      Array.from({ length: 5 }, () => payments.decideApprovalByToken(notices[0]!.token, 'approve')),
    );
    expect(taps.filter((t) => t.status === 'fulfilled')).toHaveLength(1);
    expect(kora.payoutCalls).toBe(1);
  });

  it('when several workers reconcile at once', async () => {
    const s = await setup();
    const { intentId } = await s.pay(100_000);
    kora.settle(`aw-${intentId}`);
    await Promise.all([payments.reconcile(), payments.reconcile(), payments.reconcile()]);
    expect(await s.status(intentId)).toBe('succeeded');
    expect(kora.payoutCalls).toBe(1);
  });
});

describe('when Kora times out', () => {
  it('keeps the budget reserved, then finds the payout went through', async () => {
    const s = await setup({ dailyBudget: naira(100_000) });
    kora.nextPayout = 'timeout_after_accepting';
    const { intentId, status } = await s.pay(100_000);
    expect(status).toBe('processing');
    expect((await s.pay(1)).status).toBe('denied');
    kora.settle(`aw-${intentId}`); // the webhook is lost
    await payments.reconcile();
    expect(await s.status(intentId)).toBe('succeeded');
  });

  it('gives the budget back only once Kora has had no record for the grace period', async () => {
    const s = await setup();
    kora.nextPayout = 'timeout_before_accepting';
    const { intentId } = await s.pay(100_000);
    later(29);
    await payments.reconcile();
    expect(await s.status(intentId)).toBe('processing');
    later(1);
    await payments.reconcile();
    expect(await s.status(intentId)).toBe('failed');
    expect(await s.money()).toEqual({ reserved: 0n, spent: 0n });
  });

  it('counts the money if a payout we gave up on succeeds later', async () => {
    const s = await setup();
    kora.nextPayout = 'timeout_before_accepting';
    const { intentId } = await s.pay(100_000);
    later(30);
    await payments.reconcile();
    const row = await one(db.manager, 'SELECT * FROM payment_intents WHERE id = $1', [intentId]);
    const req = { reference: row!.reference, amount: naira(100_000), currency: 'NGN', bankCode: '033' };
    kora.payouts.set(row!.reference, { request: req as never, status: 'processing' });
    await webhook(intentId);
    expect(await s.status(intentId)).toBe('succeeded');
    expect(await s.money()).toEqual({ reserved: 0n, spent: naira(100_000) });
    expect(await actions(s.agentId)).toContain('payment.late_success');
  });

  it('sends a payment that was approved just before a crash', async () => {
    const s = await setup();
    kora.payout = async () => { throw new Error('unused'); };
    const { intentId } = await s.pay(100_000);
    expect(await s.status(intentId)).toBe('processing'); // even a client bug is treated as "unknown"
    const fresh = new MockKora();
    const restarted = new PaymentsService({ db, providers: new Providers(fresh), now: () => clock, notifyOwner: async () => {} });
    await db.query(`UPDATE payment_intents SET status = 'approved' WHERE id = $1`, [intentId]);
    await restarted.reconcile();
    expect(fresh.payouts.has(`aw-${intentId}`)).toBe(true);
  });
});

describe('webhooks', () => {
  it('rejects a forged signature', async () => {
    const s = await setup();
    const { intentId } = await s.pay(100_000);
    const { rawBody } = kora.settle(`aw-${intentId}`);
    await expect(deliver('kora', { rawBody, signature: 'f'.repeat(64) })).rejects.toThrow('Invalid signature');
    expect(await s.status(intentId)).toBe('processing');
  });

  it('does not settle when the amount is wrong', async () => {
    const s = await setup();
    const { intentId } = await s.pay(100_000);
    kora.payouts.get(`aw-${intentId}`)!.request.amount = naira(900_000);
    await webhook(intentId);
    expect(await s.status(intentId)).toBe('processing');
    expect(await actions(s.agentId)).toContain('payment.conflict');
  });

  it('never gives budget back when a failure arrives after success', async () => {
    const s = await setup();
    const { intentId } = await s.pay(100_000);
    await webhook(intentId);
    kora.payouts.get(`aw-${intentId}`)!.request.bankCode = '035';
    await webhook(intentId);
    expect(await s.status(intentId)).toBe('succeeded');
    expect(await actions(s.agentId)).toContain('payment.conflict');
  });

  it('ignores a payout that is not ours', async () => {
    kora.payouts.set('someone-else', { request: { amount: 1n, currency: 'NGN', bankCode: '033' } as never, status: 'processing' });
    const { rawBody, signature } = kora.settle('someone-else');
    expect(await deliver('kora', { rawBody, signature })).toBe('ignored');
  });

  it('a payout Kora refuses up front fails at once and frees the budget', async () => {
    const s = await setup();
    await db.query(`UPDATE payees SET bank_code = '011', account_number = '9999999999' WHERE id = $1`, [s.payeeId]);
    const { intentId } = await s.pay(100_000);
    expect(await s.status(intentId)).toBe('failed');
    expect(await s.money()).toEqual({ reserved: 0n, spent: 0n });
  });
});

describe('with two providers', () => {
  // The same wallet, now with Paystack too. Kora stays the default.
  beforeEach(() => {
    const providers = new Providers(kora, paystack);
    owner = new OwnerService(db, providers, () => clock);
    payments = new PaymentsService({
      db, providers, now: () => clock, notifyOwner: async (notice) => void notices.push(notice),
    });
  });
  const addPaystackPayee = async (ownerId: string) => {
    const payee = await owner.addPayee(ownerId, {
      name: 'Example Printers', bankCode: '057', accountNumber: '1000000001', currency: 'NGN', provider: 'paystack',
    });
    await owner.allowPayee(ownerId, payee.id);
    return payee.id;
  };
  const viaPaystack = async (policy: Partial<Policy> = {}) => {
    const s = await setup(policy);
    const payeeId = await addPaystackPayee(s.ownerId);
    return { ...s, paystackPayee: payeeId };
  };

  it('sends each payment through its own payee\'s provider, and nowhere else', async () => {
    const s = await viaPaystack();
    const a = await s.pay(1_000);
    const b = await s.pay(2_000, { payeeId: s.paystackPayee });
    expect([...kora.payouts.keys()]).toEqual([`aw-${a.intentId}`]);
    expect([...paystack.payouts.keys()]).toEqual([`aw-${b.intentId}`]);
    expect(await deliver('paystack', paystack.settle(`aw-${b.intentId}`))).toBe('applied');
    expect(await s.status(b.intentId)).toBe('succeeded');
    expect((await payments.getLimits(s.agentId)).payees.map((p) => p.provider).sort()).toEqual(['Kora', 'Paystack']);
  });

  it('shares one budget, even when both are used at once', async () => {
    const s = await viaPaystack({ dailyBudget: naira(300_000) });
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => s.pay(100_000, i % 2 ? { payeeId: s.paystackPayee } : {})),
    );
    expect(results.filter((r) => r.status === 'processing')).toHaveLength(3);
    expect(kora.payouts.size + paystack.payouts.size).toBe(3);
  });

  it('never tries the other provider when one times out', async () => {
    const s = await viaPaystack();
    paystack.nextPayout = 'timeout_before_accepting';
    const { intentId } = await s.pay(1_000, { payeeId: s.paystackPayee });
    later(30);
    await payments.reconcile();
    expect(await s.status(intentId)).toBe('failed');
    expect(kora.payoutCalls).toBe(0);
  });

  it('does not let one provider settle a payment made through the other', async () => {
    const s = await viaPaystack();
    const { intentId } = await s.pay(1_000);
    const reference = `aw-${intentId}`;
    paystack.payouts.set(reference, { request: kora.payouts.get(reference)!.request, status: 'processing' });
    expect(await deliver('paystack', paystack.settle(reference, 'failed'))).toBe('ignored');
    await expect(deliver('paystack', kora.settle(reference))).rejects.toThrow('Invalid signature');
    await expect(deliver('stripe', kora.settle(reference))).rejects.toMatchObject({ status: 404 });
    expect(await s.status(intentId)).toBe('processing');
  });

  it('gives the budget back once when the money is returned, before or after it was confirmed', async () => {
    const s = await viaPaystack({ dailyBudget: naira(100_000) });
    for (const confirmFirst of [true, false]) {
      const { intentId, status } = await s.pay(100_000, { payeeId: s.paystackPayee });
      expect(status).toBe('processing');
      const reference = `aw-${intentId}`;
      if (confirmFirst) {
        await deliver('paystack', paystack.settle(reference));
        expect((await s.pay(1)).status).toBe('denied');
      }
      const returned = paystack.settle(reference, 'reversed');
      await Promise.all([deliver('paystack', returned), deliver('paystack', returned)]);
      expect(await s.status(intentId)).toBe('reversed');
      expect(await s.money()).toEqual({ reserved: 0n, spent: 0n });
      await deliver('paystack', paystack.settle(reference)); // an old "success" that arrives last changes nothing
      expect(await s.status(intentId)).toBe('reversed');
    }
    expect(await actions(s.agentId)).toContain('payment.conflict');
  });

  it('ignores a return after a failure, because that budget was already given back', async () => {
    const s = await viaPaystack();
    const { intentId } = await s.pay(1_000, { payeeId: s.paystackPayee });
    await deliver('paystack', paystack.settle(`aw-${intentId}`, 'failed'));
    await deliver('paystack', paystack.settle(`aw-${intentId}`, 'reversed'));
    expect(await s.status(intentId)).toBe('failed');
  });

  it('stops payments when a payee changes provider, until the owner allows it again', async () => {
    const s = await viaPaystack();
    await s.pay(850_000); // waits for the owner
    await owner.setPayeeProvider(s.ownerId, s.payeeId, 'paystack');
    expect((await s.pay(1_000)).reasons[0]!.code).toBe('PAYEE_NOT_ALLOWLISTED');
    expect((await payments.decideApprovalByToken(notices[0]!.token, 'approve')).status).toBe('denied');
    await s.pay(850_000);
    await owner.allowPayee(s.ownerId, s.payeeId);
    const { intentId } = await s.pay(1_000);
    expect([...paystack.payouts.keys()]).toEqual([`aw-${intentId}`]);
    expect(kora.payoutCalls).toBe(0);
  });

  it('follows the payee when a waiting payment is approved after a change', async () => {
    const s = await viaPaystack();
    const { intentId } = await s.pay(850_000);
    await owner.setPayeeProvider(s.ownerId, s.payeeId, 'paystack');
    await owner.allowPayee(s.ownerId, s.payeeId);
    await payments.decideApprovalByToken(notices[0]!.token, 'approve');
    expect(await deliver('paystack', paystack.settle(`aw-${intentId}`))).toBe('applied');
    expect(await s.status(intentId)).toBe('succeeded');
    expect(kora.payoutCalls).toBe(0);
  });

  it("refuses to change a stranger's payee, or to a provider that is off or cannot find the account", async () => {
    const [s, other] = [await viaPaystack(), await viaPaystack()];
    await expect(owner.setPayeeProvider(other.ownerId, s.payeeId, 'paystack')).rejects.toMatchObject({ status: 404 });
    await expect(owner.setPayeeProvider(s.ownerId, s.payeeId, 'stripe')).rejects.toThrow('not set up');
    await expect(owner.setPayeeProvider(s.ownerId, s.payeeId, 'kora')).rejects.toThrow('already uses Kora');
    paystack.resolveAccount = async () => null;
    await expect(owner.setPayeeProvider(s.ownerId, s.payeeId, 'paystack')).rejects.toThrow('nothing changed');
    expect((await s.pay(1_000)).status).toBe('processing');
  });

  it('does not let a refused account back in through the other provider', async () => {
    const s = await viaPaystack();
    await owner.allowPayee(s.ownerId, s.paystackPayee, false);
    const again = { name: 'Example Printers', bankCode: '057', accountNumber: '1000000001', reason: 'Please' };
    expect(await payments.requestPayee(s.agentId, again)).toMatchObject({ status: 'refused' });
  });

  it('shows the balance it can read when one provider is down', async () => {
    const s = await setup();
    paystack.availableBalance = async () => { throw new Error('down'); };
    expect(await payments.checkBalances(s.agentId, 'NGN')).toEqual([
      { provider: 'Kora', available: 1_000_000_000n }, { provider: 'Paystack', available: null },
    ]);
    kora.availableBalance = async () => { throw new Error('down'); };
    await expect(payments.checkBalances(s.agentId, 'NGN')).rejects.toMatchObject({ status: 502 });
  });

  it('sends nothing, and keeps money reserved, while a provider is switched off', async () => {
    const s = await viaPaystack();
    const sent = await s.pay(1_000, { payeeId: s.paystackPayee });
    paystack.settle(`aw-${sent.intentId}`);
    const withPaystack = payments;
    payments = new PaymentsService({ db, providers: new Providers(kora), now: () => clock, notifyOwner: async () => {} });
    later(60);
    await payments.reconcile();
    expect(await s.status(sent.intentId)).toBe('processing');
    expect((await payments.getLimits(s.agentId)).payees.map((p) => p.provider)).toEqual(['Kora']);
    const blocked = await s.pay(2_000, { payeeId: s.paystackPayee });
    expect(await s.status(blocked.intentId)).toBe('failed');
    payments = withPaystack;
    await payments.reconcile();
    expect(await s.status(sent.intentId)).toBe('succeeded');
    expect(paystack.payoutCalls).toBe(1);
  });
});

describe('approvals', () => {
  it('denies', async () => {
    const s = await setup();
    await s.pay(850_000);
    const result = await payments.decideApprovalByToken(notices[0]!.token, 'deny');
    expect(result).toMatchObject({ status: 'denied', reasons: [{ code: 'DENIED_BY_OWNER' }] });
    expect(kora.payoutCalls).toBe(0);
  });

  it('expires after 15 minutes', async () => {
    const s = await setup();
    const { intentId } = await s.pay(850_000);
    later(15);
    expect((await payments.decideApprovalByToken(notices[0]!.token, 'approve')).status).toBe('denied');
    expect(await s.status(intentId)).toBe('denied');
    expect(kora.payoutCalls).toBe(0);
  });

  it('is expired by the scheduled job', async () => {
    const s = await setup();
    const { intentId } = await s.pay(850_000);
    later(15);
    await payments.reconcile();
    expect(await s.status(intentId)).toBe('denied');
  });

  it('cannot be forged or used by another owner', async () => {
    const [s, other] = [await setup(), await setup()];
    await s.pay(850_000);
    await expect(payments.decideApprovalByToken('guess', 'approve')).rejects.toThrow('not found');
    await expect(payments.decideApproval(other.ownerId, notices[0]!.approvalId, 'approve')).rejects.toThrow('not found');
  });

  it.each([
    ['the agent was revoked', 'AGENT_NOT_ACTIVE'],
    ['the cap was lowered', 'OVER_PER_PAYMENT_CAP'],
    ['the payee was removed', 'PAYEE_NOT_ALLOWLISTED'],
  ])('is re-checked: %s', async (_name, code) => {
    const s = await setup();
    await s.pay(850_000);
    if (code === 'AGENT_NOT_ACTIVE') await owner.setAgentStatus(s.ownerId, s.agentId, 'revoked');
    if (code === 'OVER_PER_PAYMENT_CAP') await owner.setPolicy(s.ownerId, s.agentId, { ...s.limits, perTxnCap: naira(1) });
    if (code === 'PAYEE_NOT_ALLOWLISTED') await owner.allowPayee(s.ownerId, s.payeeId, false);
    const result = await payments.decideApprovalByToken(notices[0]!.token, 'approve');
    expect(result).toMatchObject({ status: 'denied', reasons: [{ code }] });
    expect(kora.payoutCalls).toBe(0);
  });

  it('survives a failed notification', async () => {
    const s = await setup();
    payments = new PaymentsService({
      db, providers: new Providers(kora), now: () => clock,
      notifyOwner: async () => { throw new Error('WhatsApp is down'); },
    });
    expect((await s.pay(850_000)).status).toBe('held');
    expect(await actions(s.agentId)).toContain('approval.notify_failed');
  });
});

describe('cancelling', () => {
  it('withdraws a waiting payment, and the owner can no longer approve it', async () => {
    const s = await setup();
    const { intentId } = await s.pay(850_000);
    const cancelled = await payments.cancelPayment(s.agentId, intentId);
    expect(cancelled).toMatchObject({ status: 'cancelled', reasons: [{ code: 'CANCELLED_BY_AGENT' }] });
    expect(await payments.cancelPayment(s.agentId, intentId)).toEqual(cancelled); // harmless twice
    expect(await payments.listPendingApprovals(s.ownerId)).toEqual([]);
    await expect(payments.decideApprovalByToken(notices[0]!.token, 'approve')).rejects.toThrow('cancelled');
    later(60 * 24);
    await payments.reconcile();
    expect(await s.status(intentId)).toBe('cancelled');
    expect(kora.payoutCalls).toBe(0);
    expect((await actions(s.agentId)).filter((a) => a === 'payment.cancelled')).toHaveLength(1);
  });

  it('refuses once the payment was sent, and for another agent', async () => {
    const s = await setup();
    const sent = await s.pay(1_000);
    await expect(payments.cancelPayment(s.agentId, sent.intentId)).rejects.toThrow('Only a payment waiting');
    const held = await s.pay(850_000);
    const other = await owner.createAgent(s.ownerId, 'other');
    await expect(payments.cancelPayment(other.id, held.intentId)).rejects.toMatchObject({ status: 404 });
    expect(await s.status(held.intentId)).toBe('held');
  });

  it('has one winner when the owner approves at the same moment', async () => {
    const s = await setup({ dailyBudget: naira(10_000_000) });
    for (let i = 0; i < 8; i++) {
      const before = kora.payoutCalls;
      const { intentId } = await s.pay(850_000);
      const approve = () => payments.decideApprovalByToken(notices.at(-1)!.token, 'approve');
      const cancel = () => payments.cancelPayment(s.agentId, intentId);
      const results = await Promise.allSettled(i % 2 ? [approve(), cancel()] : [cancel(), approve()]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(kora.payoutCalls - before).toBe((await s.status(intentId)) === 'cancelled' ? 0 : 1);
    }
  });
});

describe('the list of payments', () => {
  it("is newest first, limited, and only the agent's own", async () => {
    const s = await setup();
    await s.pay(1_000, { idempotencyKey: 'first' });
    later(1);
    await s.pay(2_000, { idempotencyKey: 'second' });
    const other = await owner.createAgent(s.ownerId, 'other');
    expect((await payments.listPayments(s.agentId, 20)).map((p) => p.idempotencyKey)).toEqual(['second', 'first']);
    expect(await payments.listPayments(s.agentId, 1)).toMatchObject([{ amount: naira(2_000), payeeName: 'Obi Foods' }]);
    expect(await payments.listPayments(other.id, 20)).toEqual([]);
  });
});

describe('a suggested payee', () => {
  const suggestion = (accountNumber = '1111111111', bankCode = '044') =>
    ({ name: 'New Chairs Ltd', bankCode, accountNumber, reason: 'Cheaper chairs' });

  it('cannot be paid until the owner accepts it', async () => {
    const s = await setup();
    expect(await payments.requestPayee(s.agentId, suggestion())).toEqual({ status: 'pending', verifiedName: 'TEST ACCOUNT', payeeId: null });
    const [request, ...rest] = await owner.listPayeeRequests(s.ownerId);
    expect(rest).toEqual([]);
    expect(request).toMatchObject({ agent: 'procurement', reason: 'Cheaper chairs', name_in_use: false });
    expect((await payments.getLimits(s.agentId)).payees).toHaveLength(1);
    expect((await s.pay(1_000, { payeeId: request!.id })).reasons[0]!.code).toBe('PAYEE_UNKNOWN');

    await owner.decidePayeeRequest(s.ownerId, request!.id, 'accept');
    const { status, payeeId } = await payments.requestPayee(s.agentId, suggestion());
    expect(status).toBe('allowed');
    expect((await s.pay(1_000, { payeeId: payeeId! })).status).toBe('processing');
    await expect(owner.decidePayeeRequest(s.ownerId, request!.id, 'refuse')).rejects.toThrow('already answered');
  });

  it('stays refused, whichever agent asks again', async () => {
    const s = await setup();
    await payments.requestPayee(s.agentId, suggestion());
    const [request] = await owner.listPayeeRequests(s.ownerId);
    await owner.decidePayeeRequest(s.ownerId, request!.id, 'refuse');
    const other = await owner.createAgent(s.ownerId, 'other');
    expect(await payments.requestPayee(other.id, suggestion())).toMatchObject({ status: 'refused', payeeId: null });
    expect(await owner.listPayeeRequests(s.ownerId)).toEqual([]);
    expect(await owner.listPayees(s.ownerId)).toHaveLength(1);
  });

  it('does not bring back a payee the owner stopped', async () => {
    const s = await setup();
    await owner.allowPayee(s.ownerId, s.payeeId, false);
    expect(await payments.requestPayee(s.agentId, suggestion('0000000000', '033'))).toMatchObject({ status: 'refused' });
    expect(await owner.listPayeeRequests(s.ownerId)).toEqual([]);
  });

  it('warns when it has the name of a payee the owner already has', async () => {
    const s = await setup();
    await payments.requestPayee(s.agentId, { ...suggestion(), name: ' obi foods' });
    expect(await owner.listPayeeRequests(s.ownerId)).toMatchObject([{ name_in_use: true }]);
  });

  it('is limited, even when asked all at once, and refused for a bad account or a paused agent', async () => {
    const s = await setup();
    await expect(payments.requestPayee(s.agentId, suggestion('9999999999', '011'))).rejects.toThrow('could not find');
    const tries = Array.from({ length: 9 }, (_, i) => payments.requestPayee(s.agentId, suggestion(`200000000${i}`)));
    expect((await Promise.allSettled(tries)).filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    expect(await owner.listPayeeRequests(s.ownerId)).toHaveLength(5);
    await owner.setAgentStatus(s.ownerId, s.agentId, 'paused');
    await expect(payments.requestPayee(s.agentId, suggestion('3000000000'))).rejects.toThrow('paused');
  });

  it("is only for its own owner to answer", async () => {
    const s = await setup();
    const stranger = await setup();
    await payments.requestPayee(s.agentId, suggestion());
    const [request] = await owner.listPayeeRequests(s.ownerId);
    expect(await owner.listPayeeRequests(stranger.ownerId)).toEqual([]);
    await expect(owner.decidePayeeRequest(stranger.ownerId, request!.id, 'accept')).rejects.toMatchObject({ status: 404 });
  });
});

describe('records', () => {
  it.each(['ledger_entries', 'audit_events', 'policies'])('%s cannot be changed or deleted', async (table) => {
    await setup().then((s) => s.pay(1_000));
    await expect(db.query(`UPDATE ${table} SET agent_id = agent_id`)).rejects.toThrow('append-only');
    await expect(db.query(`DELETE FROM ${table}`)).rejects.toThrow('append-only');
  });

  it('refuses a ledger posting that does not balance', async () => {
    const s = await setup();
    const { intentId } = await s.pay(1_000);
    await expect(db.query(
      `INSERT INTO ledger_entries (agent_id, intent_id, posting, account, debit, credit, created_at)
       VALUES ($1, $2, 'release', 'budget', 5, 0, now())`, [s.agentId, intentId],
    )).rejects.toThrow('does not balance');
  });

  it('detects tampering with the audit log', async () => {
    await setup();
    const last = (await one(db.manager, 'SELECT * FROM audit_events ORDER BY id DESC LIMIT 1'))!;
    const rewrite = async (payload: string) => {
      await db.query('ALTER TABLE audit_events DISABLE TRIGGER append_only');
      await db.query('UPDATE audit_events SET payload_json = $1 WHERE id = $2', [payload, last.id]);
      await db.query('ALTER TABLE audit_events ENABLE TRIGGER append_only');
    };
    await rewrite('{"tampered":true}');
    expect(await findBrokenAuditEvent(db.manager)).toBe(last.id);
    await rewrite(last.payload_json);
  });

  it('stores no raw tokens', async () => {
    const s = await setup();
    await s.pay(850_000);
    const token = notices[0]!.token;
    const rows = await sql(db.manager, 'SELECT payload_json FROM audit_events');
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(JSON.stringify(await sql(db.manager, 'SELECT * FROM approvals'))).not.toContain(token);
  });
});

describe('with a provider that does not sign its webhooks', () => {
  let flutterwave: MockFlutterwave;
  beforeEach(() => {
    flutterwave = new MockFlutterwave();
    const providers = new Providers(kora, flutterwave);
    owner = new OwnerService(db, providers, () => clock);
    payments = new PaymentsService({ db, providers, now: () => clock, notifyOwner: async () => {} });
  });
  const pay = async () => {
    const s = await setup();
    await owner.setPayeeProvider(s.ownerId, s.payeeId, 'flutterwave');
    await owner.allowPayee(s.ownerId, s.payeeId);
    const { intentId } = await s.pay(1_000);
    return { ...s, intentId, reference: `aw-${intentId}` };
  };
  /** What anyone who has seen the hash could send. */
  const forge = (reference: string, status: 'success' | 'failed') => {
    const payout = flutterwave.payouts.get(reference)!;
    const before = payout.status;
    const sent = flutterwave.settle(reference, status);
    payout.status = before;
    return sent;
  };

  it('finishes the payment after looking it up', async () => {
    const s = await pay();
    const sent = flutterwave.settle(s.reference);
    expect(await deliver('flutterwave', sent)).toBe('applied');
    expect(await s.status(s.intentId)).toBe('succeeded');
    await deliver('flutterwave', sent);
    expect((await actions(s.agentId)).filter((a) => a === 'payment.succeeded')).toHaveLength(1);
  });

  it.each(['success', 'failed'] as const)('does not believe a forged "%s"', async (status) => {
    const s = await pay();
    await deliver('flutterwave', forge(s.reference, status));
    expect(await s.status(s.intentId)).toBe('processing');
  });

  it('does not give budget back for a forged failure after the money left', async () => {
    const s = await pay();
    await deliver('flutterwave', flutterwave.settle(s.reference));
    const before = await s.money();
    await deliver('flutterwave', forge(s.reference, 'failed'));
    expect(await s.money()).toEqual(before);
  });

  it('refuses a wrong hash, and asks for a retry when the lookup fails', async () => {
    const s = await pay();
    const sent = flutterwave.settle(s.reference);
    await expect(deliver('flutterwave', { ...sent, signature: 'guess' })).rejects.toThrow('Invalid signature');
    flutterwave.getPayout = async () => { throw new Error('down'); };
    await expect(deliver('flutterwave', sent)).rejects.toMatchObject({ status: 502 });
    expect(await s.status(s.intentId)).toBe('processing');
  });

  it('gives the budget back when the provider cannot take kobo', async () => {
    const s = await pay();
    const before = await s.money();
    const { intentId } = await s.pay(0, { amount: 100_050n });
    expect(await s.status(intentId)).toBe('failed');
    expect(await s.money()).toEqual(before);
  });

  it('ignores a payment that went through another provider', async () => {
    const s = await setup();
    const { intentId } = await s.pay(1_000);
    const reference = `aw-${intentId}`;
    flutterwave.payouts.set(reference, { request: kora.payouts.get(reference)!.request, status: 'processing' });
    expect(await deliver('flutterwave', flutterwave.settle(reference))).toBe('ignored');
    expect(await s.status(intentId)).toBe('processing');
  });
});

describe('with a provider that refunds transfers', () => {
  it('gives the budget back when money returns, even after it was paid', async () => {
    const nomba = new MockNomba();
    const providers = new Providers(kora, nomba);
    owner = new OwnerService(db, providers, () => clock);
    payments = new PaymentsService({ db, providers, now: () => clock, notifyOwner: async () => {} });
    const s = await setup();
    await owner.setPayeeProvider(s.ownerId, s.payeeId, 'nomba');
    await owner.allowPayee(s.ownerId, s.payeeId);
    const before = await s.money();
    const { intentId } = await s.pay(1_000);
    await deliver('nomba', nomba.settle(`aw-${intentId}`));
    expect(await s.status(intentId)).toBe('succeeded');
    await deliver('nomba', nomba.settle(`aw-${intentId}`, 'reversed'));
    expect(await s.status(intentId)).toBe('reversed');
    expect(await s.money()).toEqual(before);
  });

  it('checks a signature that also covers another header', async () => {
    const providers = new Providers(
      kora, new NombaClient({ accountId: 'a', clientId: 'b', clientSecret: 'c', webhookKey: 'key' }),
    );
    payments = new PaymentsService({ db, providers, now: () => clock, notifyOwner: async () => {} });
    const body = JSON.stringify({ event_type: 'payment_success', data: {} });
    const time = '2026-01-01T00:00:00Z';
    const send = (timestamp: string) => payments.handleWebhook('nomba', body, (name) =>
      ({ 'nomba-signature': sign(body, time, 'key'), 'nomba-timestamp': timestamp })[name]);
    expect(await send(time)).toBe('ignored');
    await expect(send('2026-01-02T00:00:00Z')).rejects.toThrow('Invalid signature');
  });
});
