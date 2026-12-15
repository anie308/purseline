import type { SpendingLimits } from '../payments/payments';
import { majorString } from './input';

export function presentLimits({ mode, agentStatus, policy, usage, payees }: SpendingLimits) {
  const left = (budget: bigint, used: bigint) => majorString(used >= budget ? 0n : budget - used);
  return {
    mode,
    agent_status: agentStatus,
    limits: policy && {
      currency: policy.currency,
      max_per_payment: majorString(policy.perTxnCap),
      needs_approval_above: majorString(policy.approvalThreshold),
      daily_budget: majorString(policy.dailyBudget),
      daily_budget_left: left(policy.dailyBudget, usage.today),
      monthly_budget: majorString(policy.monthlyBudget),
      monthly_budget_left: left(policy.monthlyBudget, usage.thisMonth),
      requests_left_this_hour: Math.max(0, policy.maxTxnsPerHour - usage.requestsLastHour),
    },
    payees: payees.map((p) => ({ payee_id: p.id, name: p.name, account_name: p.verifiedName, paid_through: p.provider })),
  };
}
