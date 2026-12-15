/**
 * The policy engine. Pure and deterministic: no I/O, no clock, no randomness.
 * The same input always gives the same decision. Amounts are integer minor
 * units (kobo) as bigint.
 */

export interface Policy {
  version: number;
  currency: string;
  /** Hard limit on one payment. An owner approval cannot override it. */
  perTxnCap: bigint;
  dailyBudget: bigint;
  monthlyBudget: bigint;
  /** Payments above this, and within the cap, wait for the owner. */
  approvalThreshold: bigint;
  maxTxnsPerHour: number;
}

export interface PolicyInput {
  agentStatus: 'active' | 'paused' | 'revoked';
  /** null when the owner has not set a policy yet. */
  policy: Policy | null;
  /** null when the payee is not one the owner has added. */
  payee: { allowlisted: boolean; verifiedName: string | null } | null;
  amount: bigint;
  currency: string;
  /** Reserved plus spent money, excluding the payment being decided. */
  usage: { today: bigint; thisMonth: bigint; requestsLastHour: number };
  /**
   * True only on the re-check after the owner approved this exact payment. It
   * waives the approval threshold, and the hourly limit (the payment used its
   * slot when it was requested). Every other rule still applies.
   */
  ownerApproved: boolean;
}

export type ReasonCode =
  | 'AGENT_NOT_ACTIVE'
  | 'NO_POLICY'
  | 'INVALID_AMOUNT'
  | 'CURRENCY_NOT_ALLOWED'
  | 'PAYEE_UNKNOWN'
  | 'PAYEE_NOT_ALLOWLISTED'
  | 'PAYEE_NOT_VERIFIED'
  | 'OVER_PER_PAYMENT_CAP'
  | 'OVER_DAILY_BUDGET'
  | 'OVER_MONTHLY_BUDGET'
  | 'TOO_MANY_REQUESTS'
  | 'NEEDS_APPROVAL'
  | 'WITHIN_LIMITS';

export interface Reason {
  code: ReasonCode;
  /** Plain words, safe to show to the agent. */
  message: string;
}

export interface Decision {
  outcome: 'allow' | 'hold' | 'deny';
  reasons: Reason[];
  policyVersion: number | null;
}

export function formatMoney(minor: bigint, currency: string): string {
  const sign = minor < 0n ? '-' : '';
  const abs = minor < 0n ? -minor : minor;
  const major = (abs / 100n).toString().replace(/\B(?=(\d{3})+$)/g, ',');
  return `${sign}${currency} ${major}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/** Any denial wins over a hold. All denial reasons are reported together. */
export function evaluate(input: PolicyInput): Decision {
  const { policy, payee, amount, usage } = input;
  const denials: Reason[] = [];
  const deny = (code: ReasonCode, message: string) => denials.push({ code, message });

  if (input.agentStatus !== 'active') deny('AGENT_NOT_ACTIVE', `This agent is ${input.agentStatus}.`);
  if (amount <= 0n) deny('INVALID_AMOUNT', 'The amount must be more than zero.');

  if (!payee) {
    deny('PAYEE_UNKNOWN', 'This payee is not one the owner has added. Only the owner can add payees.');
  } else {
    if (!payee.allowlisted) deny('PAYEE_NOT_ALLOWLISTED', 'The owner has not allowed payments to this payee.');
    if (!payee.verifiedName) deny('PAYEE_NOT_VERIFIED', "This payee's account name has not been verified.");
  }

  if (!policy) {
    deny('NO_POLICY', 'The owner has not set spending limits for this agent.');
    return { outcome: 'deny', reasons: denials, policyVersion: null };
  }

  const money = (minor: bigint) => formatMoney(minor, policy.currency);

  if (input.currency !== policy.currency) {
    deny('CURRENCY_NOT_ALLOWED', `This agent can only pay in ${policy.currency}.`);
  } else {
    if (amount > policy.perTxnCap) {
      deny('OVER_PER_PAYMENT_CAP', `${money(amount)} is over the ${money(policy.perTxnCap)} limit for one payment.`);
    }
    if (usage.today + amount > policy.dailyBudget) {
      deny('OVER_DAILY_BUDGET', `Daily budget left: ${money(remaining(policy.dailyBudget, usage.today))}.`);
    }
    if (usage.thisMonth + amount > policy.monthlyBudget) {
      deny('OVER_MONTHLY_BUDGET', `Monthly budget left: ${money(remaining(policy.monthlyBudget, usage.thisMonth))}.`);
    }
  }
  if (!input.ownerApproved && usage.requestsLastHour >= policy.maxTxnsPerHour) {
    deny('TOO_MANY_REQUESTS', `This agent can request ${policy.maxTxnsPerHour} payments an hour. Try again later.`);
  }

  const policyVersion = policy.version;
  if (denials.length > 0) return { outcome: 'deny', reasons: denials, policyVersion };

  if (!input.ownerApproved && amount > policy.approvalThreshold) {
    const message = `Payments above ${money(policy.approvalThreshold)} need the owner's approval.`;
    return { outcome: 'hold', reasons: [{ code: 'NEEDS_APPROVAL', message }], policyVersion };
  }
  return {
    outcome: 'allow',
    reasons: [{ code: 'WITHIN_LIMITS', message: 'Within all spending limits.' }],
    policyVersion,
  };
}

function remaining(budget: bigint, used: bigint): bigint {
  return used >= budget ? 0n : budget - used;
}
