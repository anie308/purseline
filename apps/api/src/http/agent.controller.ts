import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, UseGuards } from '@nestjs/common';
import { formatMoney } from '@agent-wallet/policy-engine';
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

const OUTCOMES = {
  requested: ['processing', 'This payment is being processed.'],
  approved: ['processing', 'This payment is allowed and is being sent.'],
  processing: ['processing', 'Sent to Kora, not confirmed yet. Check its status later. Do not pay again.'],
  succeeded: ['completed', 'Kora confirmed this payment.'],
  held: ['pending_approval', 'Waiting for the owner. Check its status later. Do not pay again.'],
  denied: ['denied', 'This payment was not made.'],
  failed: ['failed', 'This payment failed and no money was counted against the budget.'],
} as const;

function present(view: PaymentView) {
  const [outcome, message] = OUTCOMES[view.status];
  const showReasons = outcome === 'denied' || outcome === 'pending_approval';
  return { payment_id: view.intentId, outcome, message, reasons: showReasons ? view.reasons : [] };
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
    const available = await this.payments.checkBalance(agentId, wanted);
    return { currency: wanted, available: majorString(available), display: formatMoney(available, wanted) };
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
      message: 'This only looks up the name. Only the owner can add a payee you can pay.',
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
    return present(view);
  }

  @Get('payments/:id')
  async status(@CallerId() agentId: string, @Param('id') id: string) {
    return present(await this.payments.getPayment(agentId, id));
  }
}
