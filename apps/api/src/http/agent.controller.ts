import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, UseGuards } from '@nestjs/common';
import { formatMoney } from '@agent-wallet/policy-engine';
import type { Mode } from '@agent-wallet/provider';
import { z } from 'zod';
import { PaymentsService, type PaymentView } from '../payments/payments';
import { AgentGuard, CallerId } from './auth';
import { account, currency, majorString, money, parse } from './input';
import { presentLimits } from './limits';

const Payment = z.object({
  payee_id: z.string().min(1).max(100),
  amount: money,
  purpose: z.string(),
  idempotency_key: z.string(),
});

const PayeeSuggestion = account.extend({
  name: z.string().trim().min(1).max(100),
  reason: z.string().trim().min(1).max(500),
});
const History = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) });

const PAYEE_OUTCOMES = {
  pending: ['pending_approval', 'Waiting for the owner. You cannot pay this account yet. Call this again later to check.'],
  allowed: ['allowed', 'The owner allows this account. Use this payee_id to pay it.'],
  refused: ['refused', 'The owner does not allow payments to this account. Do not suggest it again.'],
} as const;

const OUTCOMES = {
  requested: ['processing', 'This payment is being processed.'],
  approved: ['processing', 'This payment is allowed and is being sent.'],
  processing: ['processing', 'Sent, but not confirmed yet. Check its status later. Do not pay again.'],
  succeeded: ['completed', 'The payment provider confirmed this payment.'],
  held: ['pending_approval', 'Waiting for the owner. Check its status later. Do not pay again.'],
  denied: ['denied', 'This payment was not made.'],
  failed: ['failed', 'This payment failed and no money was counted against the budget.'],
  reversed: ['reversed', 'The money was sent and then came back, so the supplier was not paid. Tell the owner.'],
  cancelled: ['cancelled', 'You cancelled this payment. It was not made.'],
} as const;

function present(mode: Mode, view: PaymentView) {
  const [outcome, message] = OUTCOMES[view.status];
  const showReasons = outcome === 'denied' || outcome === 'pending_approval';
  return { mode, payment_id: view.intentId, outcome, message, reasons: showReasons ? view.reasons : [] };
}

/** Everything an agent can do. The MCP server is a thin layer over these routes. */
@Controller('agent')
@UseGuards(AgentGuard)
export class AgentController {
  constructor(@Inject(PaymentsService) private readonly payments: PaymentsService) {}

  @Get('limits')
  async limits(@CallerId() agentId: string) {
    return presentLimits(await this.payments.getLimits(agentId));
  }

  @Get('balance')
  async balance(@CallerId() agentId: string, @Query('currency') code: string) {
    const wanted = parse(currency, code);
    const balances = await this.payments.checkBalances(agentId, wanted);
    return {
      mode: this.payments.mode,
      currency: wanted,
      balances: balances.map(({ provider, available }) => ({
        provider,
        available: available === null ? null : majorString(available),
        display: available === null ? 'Not available right now' : formatMoney(available, wanted),
      })),
    };
  }

  @Post('verify-payee')
  @HttpCode(200)
  async verify(@CallerId() agentId: string, @Body() body: unknown) {
    const input = parse(account, body);
    const { policy } = await this.payments.getLimits(agentId);
    const name = await this.payments.lookUpAccount(
      agentId, input.bank_code, input.account_number, policy?.currency ?? 'NGN',
    );
    return {
      found: name !== null,
      account_name: name,
      message: 'This only looks up the name. To pay a new account, suggest it with request_payee. The owner decides.',
    };
  }

  @Post('payments')
  @HttpCode(200)
  async pay(@CallerId() agentId: string, @Body() body: unknown) {
    const input = parse(Payment, body);
    const { policy } = await this.payments.getLimits(agentId);
    const view = await this.payments.requestPayment(agentId, {
      payeeId: input.payee_id,
      amount: input.amount,
      currency: policy?.currency ?? 'NGN', // with no policy, the engine denies it anyway
      purpose: input.purpose,
      idempotencyKey: input.idempotency_key,
    });
    return present(this.payments.mode, view);
  }

  @Post('payee-requests')
  @HttpCode(200)
  async suggestPayee(@CallerId() agentId: string, @Body() body: unknown) {
    const input = parse(PayeeSuggestion, body);
    const view = await this.payments.requestPayee(agentId, {
      name: input.name, bankCode: input.bank_code, accountNumber: input.account_number, reason: input.reason,
    });
    const [outcome, message] = PAYEE_OUTCOMES[view.status];
    return { outcome, message, account_name: view.verifiedName, payee_id: view.payeeId };
  }

  @Get('payments')
  async history(@CallerId() agentId: string, @Query() query: unknown) {
    const rows = await this.payments.listPayments(agentId, parse(History, query).limit);
    return {
      payments: rows.map((r) => {
        const { message: _, ...view } = present(this.payments.mode, r);
        return {
          ...view, payee: r.payeeName, amount: majorString(r.amount), currency: r.currency, purpose: r.purpose,
          idempotency_key: r.idempotencyKey, requested_at: r.createdAt,
        };
      }),
    };
  }

  @Post('payments/:id/cancel')
  @HttpCode(200)
  async cancel(@CallerId() agentId: string, @Param('id') id: string) {
    return present(this.payments.mode, await this.payments.cancelPayment(agentId, id));
  }

  @Get('payments/:id')
  async status(@CallerId() agentId: string, @Param('id') id: string) {
    return present(this.payments.mode, await this.payments.getPayment(agentId, id));
  }
}
