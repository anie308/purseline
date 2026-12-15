import { describe, expect, it } from 'vitest';
import { evaluate, formatMoney, type Policy, type PolicyInput, type ReasonCode } from '../src/index';

const naira = (n: number) => BigInt(n) * 100n;

const policy: Policy = {
  version: 3,
  currency: 'NGN',
  perTxnCap: naira(1_000_000),
  dailyBudget: naira(2_000_000),
  monthlyBudget: naira(10_000_000),
  approvalThreshold: naira(500_000),
  maxTxnsPerHour: 10,
};
const input = (over: Partial<PolicyInput> = {}): PolicyInput => ({
  agentStatus: 'active',
  policy,
  payee: { allowlisted: true, verifiedName: 'OBI FOODS' },
  amount: naira(320_000),
  currency: 'NGN',
  usage: { today: 0n, thisMonth: 0n, requestsLastHour: 0 },
  ownerApproved: false,
  ...over,
});
const usage = (today: bigint, thisMonth: bigint, requestsLastHour = 0) => ({
  usage: { today, thisMonth, requestsLastHour },
});

type Case = [name: string, over: Partial<PolicyInput>, outcome: string, codes: ReasonCode[]];
const cases: Case[] = [
  ['ordinary payment', {}, 'allow', ['WITHIN_LIMITS']],
  ['one kobo', { amount: 1n }, 'allow', ['WITHIN_LIMITS']],
  ['zero', { amount: 0n }, 'deny', ['INVALID_AMOUNT']],
  ['negative', { amount: -1n }, 'deny', ['INVALID_AMOUNT']],

  ['exactly at the threshold', { amount: naira(500_000) }, 'allow', ['WITHIN_LIMITS']],
  ['one kobo over the threshold', { amount: naira(500_000) + 1n }, 'hold', ['NEEDS_APPROVAL']],
  ['exactly at the cap', { amount: naira(1_000_000) }, 'hold', ['NEEDS_APPROVAL']],
  ['one kobo over the cap', { amount: naira(1_000_000) + 1n }, 'deny', ['OVER_PER_PAYMENT_CAP']],

  ['exactly uses the daily budget', usage(naira(1_680_000), 0n), 'allow', ['WITHIN_LIMITS']],
  ['one kobo over daily', usage(naira(1_680_000) + 1n, 0n), 'deny', ['OVER_DAILY_BUDGET']],
  ['exactly uses the monthly budget', usage(0n, naira(9_680_000)), 'allow', ['WITHIN_LIMITS']],
  ['one kobo over monthly', usage(0n, naira(9_680_000) + 1n), 'deny', ['OVER_MONTHLY_BUDGET']],
  ['budget lowered below what is spent', usage(naira(3_000_000), 0n), 'deny', ['OVER_DAILY_BUDGET']],

  ['last request of the hour', usage(0n, 0n, 9), 'allow', ['WITHIN_LIMITS']],
  ['one request too many', usage(0n, 0n, 10), 'deny', ['TOO_MANY_REQUESTS']],

  ['unknown payee', { payee: null }, 'deny', ['PAYEE_UNKNOWN']],
  ['payee not allowlisted', { payee: { allowlisted: false, verifiedName: 'X' } }, 'deny', ['PAYEE_NOT_ALLOWLISTED']],
  ['payee not verified', { payee: { allowlisted: true, verifiedName: null } }, 'deny', ['PAYEE_NOT_VERIFIED']],
  ['paused agent', { agentStatus: 'paused' }, 'deny', ['AGENT_NOT_ACTIVE']],
  ['revoked agent', { agentStatus: 'revoked' }, 'deny', ['AGENT_NOT_ACTIVE']],
  ['no policy fails closed', { policy: null }, 'deny', ['NO_POLICY']],
  ['wrong currency', { currency: 'USD' }, 'deny', ['CURRENCY_NOT_ALLOWED']],

  ['approved: threshold waived', { amount: naira(850_000), ownerApproved: true }, 'allow', ['WITHIN_LIMITS']],
  ['approved: hourly limit waived', { ownerApproved: true, ...usage(0n, 0n, 10) }, 'allow', ['WITHIN_LIMITS']],
  ['approved: cap still applies', { amount: naira(1_000_001), ownerApproved: true }, 'deny', ['OVER_PER_PAYMENT_CAP']],
  ['approved: budget still applies', { ownerApproved: true, ...usage(naira(2_000_000), 0n) }, 'deny', ['OVER_DAILY_BUDGET']],
  ['approved: revoked agent still denied', { ownerApproved: true, agentStatus: 'revoked' }, 'deny', ['AGENT_NOT_ACTIVE']],
  ['approved: payee still checked', { ownerApproved: true, payee: null }, 'deny', ['PAYEE_UNKNOWN']],

  ['reports every denial', { payee: null, agentStatus: 'paused', amount: naira(3_000_000) }, 'deny',
    ['AGENT_NOT_ACTIVE', 'PAYEE_UNKNOWN', 'OVER_PER_PAYMENT_CAP', 'OVER_DAILY_BUDGET']],
];

describe('evaluate', () => {
  it.each(cases)('%s', (_name, over, outcome, codes) => {
    const decision = evaluate(input(over));
    expect(decision.outcome).toBe(outcome);
    expect(decision.reasons.map((r) => r.code)).toEqual(codes);
    expect(decision.policyVersion).toBe(over.policy === null ? null : 3);
  });

  it('is deterministic and does not change its input', () => {
    const frozen = Object.freeze(input({ amount: naira(850_000) }));
    expect(evaluate(frozen)).toEqual(evaluate(frozen));
  });

  it('never reports negative budget', () => {
    expect(evaluate(input(usage(naira(3_000_000), 0n))).reasons[0]?.message).toBe('Daily budget left: NGN 0.00.');
  });
});

it.each([
  [0n, 'NGN 0.00'],
  [5n, 'NGN 0.05'],
  [32_000_000n, 'NGN 320,000.00'],
  [-123_456n, '-NGN 1,234.56'],
])('formats %s', (minor, text) => expect(formatMoney(minor, 'NGN')).toBe(text));
