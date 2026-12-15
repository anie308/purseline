import { Body, Controller, Get, Header, Headers, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import { formatMoney } from '@agent-wallet/policy-engine';
import type { Mode } from '@agent-wallet/provider';
import { z } from 'zod';
import { UserError } from '../errors';
import { PaymentsService } from '../payments/payments';
import { parse } from './input';

const CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

const BANDS: Record<Mode, string> = {
  live: '<b>Live.</b> This is real money.',
  test: '<b>Test.</b> No real money moves.',
};

const LOGO =
  '<svg width="32" height="32" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><circle cx="24" cy="30" r="12" fill="none" stroke="currentColor" stroke-width="7"/><path fill="#ffc61a" d="M9.5 21.5C9 12 13 5.5 20 4.5c7-1 10 2.5 15 2 6-.6 9.5 4 8.5 8.5-.8 3.6-3.5 5-6 5.5C29 15.5 18 16 9.5 21.5Z"/><path fill="none" stroke="#ffc61a" stroke-width="3.5" stroke-linecap="round" d="M8 25.5C16 18.5 30 17 40 23" /></svg>';

/** Routes with no login. Each one checks its own proof: a one-time token or the provider's signature. */
@Controller()
export class PublicController {
  constructor(@Inject(PaymentsService) private readonly payments: PaymentsService) {}

  private page(title: string, body: string): string {
    return render(this.payments.mode, title, body);
  }

  /** Public, so the sign-in page can say which mode this is. */
  @Get('health')
  health() {
    return { ok: true, mode: this.payments.mode };
  }

  /** Shows the payment and changes nothing, so a chat app's link preview cannot approve it. */
  @Get('a/:token')
  @Header('content-type', 'text/html; charset=utf-8')
  @Header('content-security-policy', CSP)
  @Header('referrer-policy', 'no-referrer')
  @Header('cache-control', 'no-store')
  async approvalPage(@Param('token') token: string): Promise<string> {
    const a = await this.payments.findPendingApprovalByToken(token);
    if (!a) return this.page('Link expired', '<p>This link was already used, was cancelled or has expired.</p>');
    const row = (label: string, value: string) => `<dt>${label}</dt><dd>${escapeHtml(value)}</dd>`;
    return this.page(
      'Approve this payment?',
      `<p class="amount">${escapeHtml(formatMoney(a.amount, a.currency))}</p>
       <dl>${row('To', a.payeeName)}${row('Account name', a.verifiedName)}${row('For', a.purpose)}${row('Agent', a.agentName)}</dl>
       <form method="post">
         <button name="decision" value="approve">Approve</button>
         <button name="decision" value="deny" class="deny">Deny</button>
       </form>`,
    );
  }

  @Post('a/:token')
  @HttpCode(200)
  @Header('content-type', 'text/html; charset=utf-8')
  @Header('content-security-policy', CSP)
  @Header('referrer-policy', 'no-referrer')
  @Header('cache-control', 'no-store')
  async decide(@Param('token') token: string, @Body() body: unknown): Promise<string> {
    const { decision } = parse(z.object({ decision: z.enum(['approve', 'deny']) }), body);
    try {
      const view = await this.payments.decideApprovalByToken(token, decision);
      if (decision === 'deny') return this.page('Denied', '<p>The payment will not be made.</p>');
      if (view.status === 'processing' || view.status === 'succeeded') {
        return this.page('Approved', '<p>The payment is on its way.</p>');
      }
      const reasons = view.reasons.map((r) => `<li>${escapeHtml(r.message)}</li>`).join('');
      return this.page('Not paid', `<p>The payment could not go ahead.</p><ul>${reasons}</ul>`);
    } catch (error) {
      if (error instanceof UserError) return this.page('Link expired', '<p>This link was already used, was cancelled or has expired.</p>');
      throw error;
    }
  }

  /** Providers retry anything other than a 200, so this must not return Nest's default 201. */
  @Post('webhooks/:provider')
  @HttpCode(200)
  async webhook(
    @Param('provider') provider: string,
    @Req() request: { rawBody?: Buffer },
    @Headers() headers: Record<string, unknown>,
  ) {
    const header = (name: string) => {
      const value = headers[name];
      return typeof value === 'string' ? value : undefined;
    };
    return { result: await this.payments.handleWebhook(provider, request.rawBody?.toString('utf8') ?? '', header) };
  }
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function render(mode: Mode, title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<style>
  :root { color-scheme: light dark }
  body { font: 17px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1.25rem }
  .mode { padding: .5rem .75rem; border-radius: .5rem; text-align: center; background: #dde4f1; color: #121a2b }
  .live { background: #a3291b; color: #fff }
  .name { display: flex; align-items: center; gap: .5rem; font-weight: 700 }
  .amount { font-size: 2rem; font-weight: 650; margin: .5rem 0 }
  dt { opacity: .7; font-size: .875rem } dd { margin: 0 0 .75rem; overflow-wrap: anywhere }
  form { display: flex; gap: .75rem; margin-top: 1.5rem }
  button { flex: 1; min-height: 3rem; font: inherit; font-weight: 600; border-radius: .6rem; cursor: pointer;
           border: 1px solid #1f4bb0; background: #1f4bb0; color: #fff }
  button.deny { background: transparent; color: inherit; border-color: currentColor }
</style></head><body><p class="mode ${mode}">${BANDS[mode]}</p><p class="name">${LOGO}AskOga</p><h1>${title}</h1>${body}</body></html>`;
}
