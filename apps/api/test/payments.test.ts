import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { DataSource } from 'typeorm';
import { MockKora } from '@agent-wallet/kora-client/mock';
import type { Policy } from '@agent-wallet/policy-engine';
import {
  balances, createDataSource, findBrokenAuditEvent, one, OwnerService, PaymentsService, sql,
  type ApprovalNotice, type PaymentRequest,
} from '../src/index';

const naira = (n: number) => BigInt(n) * 100n;
const START = new Date('2026-12-11T11:00:00Z');

let db: DataSource;
let kora: MockKora;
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
  clock = new Date(START);
  notices = [];
  owner = new OwnerService(db, kora, () => clock);
  payments = new PaymentsService({
    db, kora, webhookSecret: kora.secretKey, now: () => clock,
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
const webhook = (intentId: string) => {
  const { rawBody, signature } = kora.settle(`aw-${intentId}`);
  return payments.handleKoraWebhook(rawBody, signature);
};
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
    const results = await Promise.all(Array.from({ length: 5 }, () => payments.handleKoraWebhook(rawBody, signature)));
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
    const restarted = new PaymentsService({ db, kora: fresh, webhookSecret: 'x', now: () => clock, notifyOwner: async () => {} });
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
    await expect(payments.handleKoraWebhook(rawBody, 'f'.repeat(64))).rejects.toThrow('Invalid signature');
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
    expect(await payments.handleKoraWebhook(rawBody, signature)).toBe('ignored');
  });

  it('a payout Kora refuses up front fails at once and frees the budget', async () => {
    const s = await setup();
    await db.query(`UPDATE payees SET bank_code = '011', account_number = '9999999999' WHERE id = $1`, [s.payeeId]);
    const { intentId } = await s.pay(100_000);
    expect(await s.status(intentId)).toBe('failed');
    expect(await s.money()).toEqual({ reserved: 0n, spent: 0n });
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
      db, kora, webhookSecret: kora.secretKey, now: () => clock,
      notifyOwner: async () => { throw new Error('WhatsApp is down'); },
    });
    expect((await s.pay(850_000)).status).toBe('held');
    expect(await actions(s.agentId)).toContain('approval.notify_failed');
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
