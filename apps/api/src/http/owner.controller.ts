import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import type { Row } from '../db';
import { OwnerService } from '../owner/owner';
import { PaymentsService } from '../payments/payments';
import { CallerId, OwnerGuard } from './auth';
import { account, currency, majorString, money, parse } from './input';
import { presentLimits } from './limits';

const name = z.string().trim().min(1).max(100);
const Id = z.uuid();
const providerId = z.string().min(1).max(50);
const PolicyBody = z.object({
  currency,
  per_payment_cap: money,
  approval_threshold: money,
  daily_budget: money,
  monthly_budget: money,
  max_payments_per_hour: z.number().int().min(0).max(10_000),
});
const Filter = z.object({ agent_id: Id.optional(), status: z.string().optional() });

@Controller()
@UseGuards(OwnerGuard)
export class OwnerController {
  constructor(
    @Inject(OwnerService) private readonly owners: OwnerService,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
  ) {}

  @Get('agents')
  async agents(@CallerId() ownerId: string) {
    return Promise.all((await this.owners.listAgents(ownerId)).map((agent) => this.withLimits(agent)));
  }

  @Get('agents/:id')
  async agent(@CallerId() ownerId: string, @Param('id') id: string) {
    return this.withLimits(await this.owners.getAgent(ownerId, parse(Id, id)));
  }

  private async withLimits(agent: Row) {
    const all = await this.payments.getLimits(agent.id);
    return {
      ...agent,
      limits: presentLimits(all).limits,
      max_payments_per_hour: all.policy?.maxTxnsPerHour ?? null,
      policy_version: all.policy?.version ?? null,
    };
  }

  /** The only response that ever contains the agent's token. */
  @Post('agents')
  createAgent(@CallerId() ownerId: string, @Body() body: unknown) {
    return this.owners.createAgent(ownerId, parse(z.object({ name }), body).name);
  }

  @Patch('agents/:id')
  async setStatus(@CallerId() ownerId: string, @Param('id') id: string, @Body() body: unknown) {
    const { status } = parse(z.object({ status: z.enum(['active', 'paused']) }), body);
    await this.owners.setAgentStatus(ownerId, parse(Id, id), status);
    return { status };
  }

  @Post('agents/:id/revoke')
  @HttpCode(200)
  async revoke(@CallerId() ownerId: string, @Param('id') id: string) {
    await this.owners.setAgentStatus(ownerId, parse(Id, id), 'revoked');
    return { status: 'revoked' };
  }

  @Put('agents/:id/policy')
  async setPolicy(@CallerId() ownerId: string, @Param('id') id: string, @Body() body: unknown) {
    const p = parse(PolicyBody, body);
    const version = await this.owners.setPolicy(ownerId, parse(Id, id), {
      currency: p.currency,
      perTxnCap: p.per_payment_cap,
      approvalThreshold: p.approval_threshold,
      dailyBudget: p.daily_budget,
      monthlyBudget: p.monthly_budget,
      maxTxnsPerHour: p.max_payments_per_hour,
    });
    return { version };
  }

  /** The payment providers this wallet can use. The first is the default. */
  @Get('providers')
  providers() {
    return this.owners.listProviders();
  }

  @Get('payees')
  payees(@CallerId() ownerId: string) {
    return this.owners.listPayees(ownerId);
  }

  /** Returns the account name from the provider. The payee cannot be paid until the owner allows it. */
  @Post('payees')
  async addPayee(@CallerId() ownerId: string, @Body() body: unknown) {
    const p = parse(account.extend({ name, currency, provider: providerId.optional() }), body);
    const added = await this.owners.addPayee(ownerId, {
      name: p.name, bankCode: p.bank_code, accountNumber: p.account_number, currency: p.currency, provider: p.provider,
    });
    return { id: added.id, verified_name: added.verifiedName, provider_name: added.provider, allowlisted: false };
  }

  /** Agents cannot pay this account again until the owner allows it. */
  @Put('payees/:id/provider')
  async setPayeeProvider(@CallerId() ownerId: string, @Param('id') id: string, @Body() body: unknown) {
    const { provider } = parse(z.object({ provider: providerId }), body);
    const changed = await this.owners.setPayeeProvider(ownerId, parse(Id, id), provider);
    return { verified_name: changed.verifiedName, provider_name: changed.provider, allowlisted: false };
  }

  @Patch('payees/:id')
  async allowPayee(@CallerId() ownerId: string, @Param('id') id: string, @Body() body: unknown) {
    const { allowlisted } = parse(z.object({ allowlisted: z.boolean() }), body);
    await this.owners.allowPayee(ownerId, parse(Id, id), allowlisted);
    return { allowlisted };
  }

  /** Payees agents have suggested and the owner has not answered. */
  @Get('payee-requests')
  payeeRequests(@CallerId() ownerId: string) {
    return this.owners.listPayeeRequests(ownerId);
  }

  @Post('payee-requests/:id/decision')
  @HttpCode(200)
  async decidePayeeRequest(@CallerId() ownerId: string, @Param('id') id: string, @Body() body: unknown) {
    const { decision } = parse(z.object({ decision: z.enum(['accept', 'refuse']) }), body);
    await this.owners.decidePayeeRequest(ownerId, parse(Id, id), decision);
    return { decision };
  }

  @Get('intents')
  async intents(@CallerId() ownerId: string, @Query() query: unknown) {
    const filter = parse(Filter, query);
    const rows = await this.owners.listIntents(ownerId, { agentId: filter.agent_id, status: filter.status });
    return rows.map((r) => ({ ...r, amount: majorString(r.amount) }));
  }

  @Get('ledger')
  async ledger(@CallerId() ownerId: string) {
    return (await this.owners.listLedger(ownerId)).map((r) => ({ ...r, amount: majorString(r.amount) }));
  }

  @Get('audit/integrity')
  async integrity() {
    return { intact: await this.owners.auditIsIntact() };
  }

  @Get('audit')
  async audit(@CallerId() ownerId: string, @Query() query: unknown) {
    const rows = await this.owners.listAudit(ownerId, parse(Filter, query).agent_id);
    return rows.map(({ payload_json, ...r }) => ({ ...r, payload: JSON.parse(payload_json) }));
  }

  @Get('approvals')
  async approvals(@CallerId() ownerId: string) {
    const pending = await this.payments.listPendingApprovals(ownerId);
    return pending.map((a) => ({
      id: a.approvalId, payment_id: a.intentId, agent: a.agentName, payee: a.payeeName, account_name: a.verifiedName,
      amount: majorString(a.amount), currency: a.currency, purpose: a.purpose, expires_at: a.expiresAt,
    }));
  }

  @Post('approvals/:id/decision')
  @HttpCode(200)
  async decide(@CallerId() ownerId: string, @Param('id') id: string, @Body() body: unknown) {
    const { decision } = parse(z.object({ decision: z.enum(['approve', 'deny']) }), body);
    const view = await this.payments.decideApproval(ownerId, id, decision);
    return { payment_id: view.intentId, status: view.status, reasons: view.reasons };
  }
}
