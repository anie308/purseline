import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { evaluate, type Decision, type Policy, type PolicyInput } from '@agent-wallet/policy-engine';
import type { Mode, PaymentProvider, PayoutStatus, Providers } from '@agent-wallet/provider';
import { audit, type Actor } from '../audit/audit';
import { one, sql, type Row, type Tx } from '../db';
import { unavailable, UserError } from '../errors';
import { post } from '../ledger/ledger';
import { hashToken } from '../owner/owner';
import { canMove, type IntentStatus } from './state-machine';

// Lock order everywhere: agent row, then intent row, then the audit chain.

export interface PaymentRequest {
  payeeId: string;
  amount: bigint;
  currency: string;
  purpose: string;
  idempotencyKey: string;
}

/** What the agent sees. It never includes the approval token. */
export interface PaymentView {
  intentId: string;
  status: IntentStatus;
  reasons: { code: string; message: string }[];
}

/** One line of the agent's own history. */
export interface PaymentSummary extends PaymentView {
  payeeName: string | null;
  amount: bigint;
  currency: string;
  purpose: string;
  idempotencyKey: string;
  createdAt: Date;
}

export interface PayeeRequest {
  name: string;
  bankCode: string;
  accountNumber: string;
  reason: string;
}

export interface PayeeRequestView {
  status: 'pending' | 'allowed' | 'refused';
  verifiedName: string | null;
  /** Set once the owner allows the account. */
  payeeId: string | null;
}

export interface SpendingLimits {
  /** Whether payments move real money. */
  mode: Mode;
  agentStatus: 'active' | 'paused' | 'revoked';
  policy: Policy | null;
  usage: PolicyInput['usage'];
  /** Payees the owner has allowed and their provider has verified. `provider` is its name, such as Kora. */
  payees: { id: string; name: string; verifiedName: string; provider: string }[];
}

export interface ProviderBalance {
  provider: string;
  /** null if this provider did not answer. */
  available: bigint | null;
}

export interface PendingApproval {
  approvalId: string;
  intentId: string;
  agentName: string;
  payeeName: string;
  verifiedName: string;
  amount: bigint;
  currency: string;
  purpose: string;
  expiresAt: Date;
}

export interface ApprovalNotice {
  approvalId: string;
  ownerId: string;
  /** For the owner only. */
  token: string;
  amount: bigint;
  currency: string;
  payeeName: string;
  purpose: string;
  expiresAt: Date;
}

export interface PaymentsOptions {
  db: DataSource;
  providers: Providers;
  notifyOwner: (notice: ApprovalNotice) => Promise<void>;
  now?: () => Date;
  approvalMinutes?: number;
  /** How long a provider may say "not found" before we accept that a payout never existed. */
  notFoundGraceMinutes?: number;
}

/** Enough for real work, and too few to bury a bad account among good ones. */
const MAX_PENDING_PAYEES = 5;
const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export class PaymentsService {
  private readonly db: DataSource;
  private readonly providers: Providers;
  private readonly now: () => Date;

  constructor(private readonly options: PaymentsOptions) {
    this.db = options.db;
    this.providers = options.providers;
    this.now = options.now ?? (() => new Date());
  }

  get mode(): Mode {
    return this.providers.mode;
  }

  /** The only way an agent can ask for money to move. */
  async requestPayment(agentId: string, request: PaymentRequest): Promise<PaymentView> {
    if (!request.idempotencyKey || request.idempotencyKey.length > 200) {
      throw new UserError('idempotency_key must be 1 to 200 characters.');
    }
    if (!request.purpose.trim() || request.purpose.length > 500) {
      throw new UserError('purpose must be 1 to 500 characters.');
    }
    if (request.amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new UserError('The amount is too large.');

    const { view, notice } = await this.db.transaction(async (tx) => {
      // This lock makes an agent's requests run one at a time, so two cannot spend the same budget.
      const agent = await lockAgent(tx, agentId);

      const existing = await one(
        tx,
        'SELECT * FROM payment_intents WHERE agent_id = $1 AND idempotency_key = $2',
        [agentId, request.idempotencyKey],
      );
      if (existing) {
        const same =
          existing.requested_payee === request.payeeId &&
          BigInt(existing.amount) === request.amount &&
          existing.currency === request.currency &&
          existing.purpose === request.purpose;
        if (!same) throw new UserError('This idempotency_key was already used for a different payment.', 409);
        return { view: toView(existing), notice: null };
      }

      const now = this.now();
      const payee = UUID.test(request.payeeId)
        ? await one(tx, 'SELECT * FROM payees WHERE id = $1 AND owner_id = $2', [request.payeeId, agent.owner_id])
        : undefined;
      const decision = await this.decide(tx, now, agent, payee, request.amount, request.currency, false);
      const status = ({ allow: 'approved', hold: 'held', deny: 'denied' } as const)[decision.outcome];

      const id = randomUUID();
      const intent = await one(
        tx,
        `INSERT INTO payment_intents (id, agent_id, payee_id, requested_payee, amount, currency, purpose,
           idempotency_key, status, decision, decision_reasons, policy_version, reference, created_at, reserved_at, provider)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING *`,
        [
          id, agentId, payee?.id ?? null, request.payeeId, request.amount.toString(), request.currency,
          request.purpose, request.idempotencyKey, status, decision.outcome, JSON.stringify(decision.reasons),
          decision.policyVersion, `aw-${id}`, now, status === 'approved' ? now : null,
          payee?.provider ?? null,
        ],
      );
      if (status === 'approved') await post(tx, now, 'reserve', toLedger(intent!));

      let notice: ApprovalNotice | null = null;
      if (status === 'held') {
        const approvalId = randomUUID();
        const token = randomBytes(32).toString('base64url');
        const expiresAt = new Date(now.getTime() + (this.options.approvalMinutes ?? 15) * 60_000);
        await tx.query(
          'INSERT INTO approvals (id, intent_id, token_hash, expires_at) VALUES ($1, $2, $3, $4)',
          [approvalId, id, hashToken(token), expiresAt],
        );
        notice = {
          approvalId, ownerId: agent.owner_id, token, amount: request.amount, currency: request.currency,
          payeeName: payee!.name, purpose: request.purpose, expiresAt,
        };
      }
      await audit(tx, now, `agent:${agentId}`, 'payment.requested', agentId, { intentId: id, ...request, decision });
      return { view: toView(intent!), notice };
    });

    if (notice) {
      // The hold is already saved and shows on the dashboard, so a failed message must not lose it.
      await this.options.notifyOwner(notice).catch(() =>
        this.db.transaction((tx) =>
          audit(tx, this.now(), 'system', 'approval.notify_failed', agentId, { intentId: view.intentId }),
        ),
      );
    }
    if (view.status !== 'approved') return view;
    await this.dispatch(view.intentId);
    return this.getPayment(agentId, view.intentId);
  }

  async getPayment(agentId: string, intentId: string): Promise<PaymentView> {
    const row = UUID.test(intentId)
      ? await one(this.db.manager, 'SELECT * FROM payment_intents WHERE id = $1 AND agent_id = $2', [intentId, agentId])
      : undefined;
    if (!row) throw new UserError('Payment not found.', 404);
    return toView(row);
  }

  /** Newest first. An agent only ever sees its own. */
  async listPayments(agentId: string, limit: number): Promise<PaymentSummary[]> {
    const rows = await sql(
      this.db.manager,
      `SELECT i.*, p.name AS payee_name FROM payment_intents i LEFT JOIN payees p ON p.id = i.payee_id
       WHERE i.agent_id = $1 ORDER BY i.created_at DESC, i.id LIMIT $2`,
      [agentId, limit],
    );
    return rows.map((r) => ({
      ...toView(r), payeeName: r.payee_name, amount: BigInt(r.amount), currency: r.currency, purpose: r.purpose,
      idempotencyKey: r.idempotency_key, createdAt: r.created_at,
    }));
  }

  /** Takes back a payment the owner has not answered yet. Nothing was reserved or sent, so no money moves. */
  async cancelPayment(agentId: string, intentId: string): Promise<PaymentView> {
    await this.getPayment(agentId, intentId); // it exists, and belongs to this agent
    return this.db.transaction(async (tx) => {
      // The same lock an approval takes, so the owner and the agent cannot both win.
      await lockAgent(tx, agentId);
      const intent = await lockIntent(tx, intentId);
      if (intent.status === 'cancelled') return toView(intent);
      if (intent.status !== 'held') {
        throw new UserError('Only a payment waiting for the owner can be cancelled. Check its status.', 409);
      }
      const now = this.now();
      const approval = (await one(tx, 'SELECT * FROM approvals WHERE intent_id = $1', [intentId]))!;
      if (approval.expires_at <= now) return this.expire(tx, now, approval, intent);
      await tx.query(`UPDATE approvals SET decision = 'cancelled', decided_at = $2 WHERE id = $1`, [approval.id, now]);
      const reason = { code: 'CANCELLED_BY_AGENT', message: 'The agent cancelled this payment.' };
      const cancelled = await this.move(tx, intent, 'cancelled', [reason]);
      await audit(tx, now, `agent:${agentId}`, 'payment.cancelled', agentId, { intentId });
      return toView(cancelled);
    });
  }

  /**
   * Suggests an account to the owner. It cannot be paid until they accept it. Asking again about the same
   * account only reports where it stands.
   */
  async requestPayee(agentId: string, request: PayeeRequest): Promise<PayeeRequestView> {
    const { policy, agentStatus } = await this.getLimits(agentId);
    if (agentStatus !== 'active') throw new UserError('You are paused, so you cannot suggest payees.', 409);
    const known = await this.findPayeeRequest(this.db.manager, agentId, request);
    if (known) return known;

    // The agent does not choose the provider. The owner can change it after accepting.
    const provider = this.providers.default;
    const verifiedName = await this.lookUpAccount(
      agentId, request.bankCode, request.accountNumber, policy?.currency ?? 'NGN',
    );
    if (verifiedName === null) {
      throw new UserError(`${provider.name} could not find this account. Check the bank code and account number.`);
    }
    return this.db.transaction(async (tx) => {
      const agent = await lockAgent(tx, agentId);
      const raced = await this.findPayeeRequest(tx, agentId, request);
      if (raced) return raced;
      const waiting = await one(
        tx, `SELECT count(*) AS n FROM payee_requests WHERE agent_id = $1 AND status = 'pending'`, [agentId],
      );
      if (Number(waiting!.n) >= MAX_PENDING_PAYEES) {
        throw new UserError('The owner already has several of your suggestions to review. Wait for an answer first.', 409);
      }
      const now = this.now();
      const row = await one(
        tx,
        `INSERT INTO payee_requests (owner_id, agent_id, name, bank_code, account_number, verified_name, reason, created_at, provider)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING RETURNING id`,
        [
          agent.owner_id, agentId, request.name, request.bankCode, request.accountNumber, verifiedName,
          request.reason, now, provider.id,
        ],
      );
      // Another of this owner's agents can suggest the same account at the same moment.
      if (row) {
        await audit(tx, now, `agent:${agentId}`, 'payee.requested', agentId, {
          requestId: row.id, ...request, verifiedName, provider: provider.id,
        });
      }
      return { status: 'pending', verifiedName, payeeId: null };
    });
  }

  /** The owner's payee list wins: a payee they later stopped is refused, even if they once accepted it. */
  private async findPayeeRequest(tx: Tx, agentId: string, request: PayeeRequest): Promise<PayeeRequestView | undefined> {
    const params = [agentId, request.bankCode, request.accountNumber];
    const payee = await one(
      tx,
      `SELECT p.id, p.allowlisted, p.verified_name FROM payees p JOIN agents g ON g.owner_id = p.owner_id
       WHERE g.id = $1 AND p.bank_code = $2 AND p.account_number = $3`,
      params,
    );
    if (payee?.allowlisted) return { status: 'allowed', verifiedName: payee.verified_name, payeeId: payee.id };
    const asked = await one(
      tx,
      `SELECT r.status, r.verified_name FROM payee_requests r JOIN agents g ON g.owner_id = r.owner_id
       WHERE g.id = $1 AND r.bank_code = $2 AND r.account_number = $3`,
      params,
    );
    if (asked?.status === 'pending') return { status: 'pending', verifiedName: asked.verified_name, payeeId: null };
    if (asked || payee) {
      return { status: 'refused', verifiedName: (asked ?? payee)!.verified_name, payeeId: null };
    }
    return undefined;
  }

  async getLimits(agentId: string): Promise<SpendingLimits> {
    const tx = this.db.manager;
    const agent = await one(tx, 'SELECT * FROM agents WHERE id = $1', [agentId]);
    if (!agent) throw new UserError('Agent not found.', 404);
    const payees = await sql(
      tx,
      `SELECT id, name, verified_name AS "verifiedName", provider FROM payees
       WHERE owner_id = $1 AND allowlisted AND verified_name IS NOT NULL AND provider = ANY($2) ORDER BY name`,
      [agent.owner_id, this.providers.all.map((p) => p.id)],
    );
    return {
      mode: this.mode,
      agentStatus: agent.status,
      policy: await loadPolicy(tx, agentId),
      usage: await loadUsage(tx, agentId, this.now()),
      payees: payees.map((p) => ({ ...p, provider: this.providers.find(p.provider)!.name })) as SpendingLimits['payees'],
    };
  }

  /**
   * Reads are logged too, so the audit trail shows everything an agent did.
   * A provider that is down hides only its own balance.
   */
  async checkBalances(agentId: string, currency: string): Promise<ProviderBalance[]> {
    const balances = await Promise.all(
      this.providers.all.map(async (provider) => ({
        provider: provider.name,
        available: await provider.availableBalance(currency).catch((error: unknown) => {
          console.error(`${provider.name} read failed:`, error instanceof Error ? error.message : error);
          return null;
        }),
      })),
    );
    await this.db.transaction((tx) =>
      audit(tx, this.now(), `agent:${agentId}`, 'balance.checked', agentId, { currency }),
    );
    if (balances.every((b) => b.available === null)) {
      throw new UserError('The balance is not available right now. Try again later.', 502);
    }
    return balances;
  }

  async lookUpAccount(agentId: string, bankCode: string, accountNumber: string, currency: string): Promise<string | null> {
    const provider = this.providers.default;
    const name = await provider.resolveAccount(bankCode, accountNumber, currency).catch(unavailable(provider.name));
    await this.db.transaction((tx) =>
      audit(tx, this.now(), `agent:${agentId}`, 'account.looked_up', agentId, {
        bankCode, accountNumber, name, provider: provider.id,
      }),
    );
    return name;
  }

  async listPendingApprovals(ownerId: string): Promise<PendingApproval[]> {
    return this.pendingApprovals('g.owner_id = $2', ownerId);
  }

  /** For the confirmation page. Looking never uses the link up. */
  async findPendingApprovalByToken(token: string): Promise<PendingApproval | undefined> {
    return (await this.pendingApprovals('a.token_hash = $2', hashToken(token)))[0];
  }

  private async pendingApprovals(where: string, param: string): Promise<PendingApproval[]> {
    const rows = await sql(
      this.db.manager,
      `SELECT a.id AS "approvalId", i.id AS "intentId", g.name AS "agentName", p.name AS "payeeName",
              p.verified_name AS "verifiedName", i.amount, i.currency, i.purpose, a.expires_at AS "expiresAt"
       FROM approvals a JOIN payment_intents i ON i.id = a.intent_id
       JOIN agents g ON g.id = i.agent_id JOIN payees p ON p.id = i.payee_id
       WHERE a.decision IS NULL AND a.expires_at > $1 AND ${where} ORDER BY a.expires_at`,
      [this.now(), param],
    );
    return rows.map((r) => ({ ...r, amount: BigInt(r.amount) }) as PendingApproval);
  }

  /** Dashboard approval. The caller must already be logged in as this owner. */
  async decideApproval(ownerId: string, approvalId: string, choice: 'approve' | 'deny'): Promise<PaymentView> {
    if (!UUID.test(approvalId)) throw new UserError('Approval not found.', 404);
    return this.resolveApproval('a.id = $1 AND g.owner_id = $2', [approvalId, ownerId], choice, 'dashboard');
  }

  /** Approval by one-time link. The token is 256 random bits and only its hash is stored. */
  async decideApprovalByToken(token: string, choice: 'approve' | 'deny'): Promise<PaymentView> {
    return this.resolveApproval('a.token_hash = $1', [hashToken(token)], choice, 'link');
  }

  private async resolveApproval(
    where: string, params: unknown[], choice: 'approve' | 'deny', channel: string,
  ): Promise<PaymentView> {
    const result = await this.db.transaction(async (tx) => {
      const found = await one(
        tx,
        `SELECT a.id, i.id AS intent_id, i.agent_id FROM approvals a
         JOIN payment_intents i ON i.id = a.intent_id JOIN agents g ON g.id = i.agent_id WHERE ${where}`,
        params,
      );
      if (!found) throw new UserError('Approval not found.', 404);
      const agent = await lockAgent(tx, found.agent_id);
      const intent = await lockIntent(tx, found.intent_id);
      const approval = (await one(tx, 'SELECT * FROM approvals WHERE id = $1', [found.id]))!;
      if (approval.decision) throw new UserError('This approval was already used, was cancelled or has expired.', 409);

      const now = this.now();
      if (approval.expires_at <= now) return this.expire(tx, now, approval, intent);

      const actor: Actor = `owner:${agent.owner_id}`;
      await tx.query(
        'UPDATE approvals SET decision = $2, decided_by = $3, decided_at = $4, channel = $5 WHERE id = $1',
        [approval.id, choice, agent.owner_id, now, channel],
      );
      if (choice === 'deny') {
        const reason = { code: 'DENIED_BY_OWNER', message: 'The owner denied this payment.' };
        const denied = await this.move(tx, intent, 'denied', [reason]);
        await audit(tx, now, actor, 'approval.denied', agent.id, { intentId: intent.id, channel });
        return toView(denied);
      }

      const payee = await one(tx, 'SELECT * FROM payees WHERE id = $1', [intent.payee_id]);
      const decision = await this.decide(tx, now, agent, payee, BigInt(intent.amount), intent.currency, true);
      const allowed = decision.outcome === 'allow';
      const moved = await this.move(tx, intent, allowed ? 'approved' : 'denied', decision.reasons);
      await tx.query(
        'UPDATE payment_intents SET policy_version = $2, decision = $3, reserved_at = $4 WHERE id = $1',
        [intent.id, decision.policyVersion, decision.outcome, allowed ? now : null],
      );
      if (allowed) await post(tx, now, 'reserve', toLedger(intent));
      await audit(tx, now, actor, 'approval.approved', agent.id, { intentId: intent.id, channel, recheck: decision });
      return toView(moved);
    });

    if (result.status !== 'approved') return result;
    await this.dispatch(result.intentId);
    return toView((await one(this.db.manager, 'SELECT * FROM payment_intents WHERE id = $1', [result.intentId]))!);
  }

  async expireStaleApprovals(): Promise<void> {
    const stale = await sql(
      this.db.manager,
      `SELECT a.id, i.id AS intent_id, i.agent_id FROM approvals a JOIN payment_intents i ON i.id = a.intent_id
       WHERE a.decision IS NULL AND a.expires_at <= $1`,
      [this.now()],
    );
    for (const row of stale) {
      await this.db.transaction(async (tx) => {
        await lockAgent(tx, row.agent_id);
        const intent = await lockIntent(tx, row.intent_id);
        const approval = (await one(tx, 'SELECT * FROM approvals WHERE id = $1', [row.id]))!;
        if (!approval.decision) await this.expire(tx, this.now(), approval, intent);
      });
    }
  }

  private async expire(tx: Tx, now: Date, approval: Row, intent: Row): Promise<PaymentView> {
    await tx.query(`UPDATE approvals SET decision = 'expired', decided_at = $2 WHERE id = $1`, [approval.id, now]);
    const reason = { code: 'APPROVAL_EXPIRED', message: 'The owner did not answer in time.' };
    const denied = await this.move(tx, intent, 'denied', [reason]);
    await audit(tx, now, 'system', 'approval.expired', intent.agent_id, { intentId: intent.id });
    return toView(denied);
  }

  /**
   * Sends one approved payment to its payee's provider. The move to `processing` is committed
   * before the call, so a crash or a second caller can never send it twice.
   */
  private async dispatch(intentId: string): Promise<void> {
    const ready = await this.db.transaction(async (tx) => {
      const found = await one(tx, 'SELECT agent_id FROM payment_intents WHERE id = $1', [intentId]);
      const agent = await lockAgent(tx, found!.agent_id);
      const intent = await lockIntent(tx, intentId);
      if (intent.status !== 'approved') return null;
      const now = this.now();
      if (agent.status !== 'active') {
        await this.finish(tx, now, intent, 'failed', 'agent is not active');
        return null;
      }
      const payee = (await one(tx, 'SELECT * FROM payees WHERE id = $1', [intent.payee_id]))!;
      const owner = (await one(tx, 'SELECT * FROM owners WHERE id = $1', [agent.owner_id]))!;
      const provider = this.providers.find(payee.provider);
      if (!provider) {
        await this.finish(tx, now, intent, 'failed', `${payee.provider} is not set up`);
        return null;
      }
      await this.move(tx, intent, 'processing');
      // Fixed from here on. Every later check and webhook must come from this provider.
      await tx.query(
        'UPDATE payment_intents SET dispatched_at = $2, provider = $3 WHERE id = $1', [intentId, now, provider.id],
      );
      await audit(tx, now, 'system', 'payout.sent', agent.id, {
        intentId, reference: intent.reference, provider: provider.id,
      });
      return { intent, payee, owner, provider };
    });
    if (!ready) return;

    const { intent, payee, owner, provider } = ready;
    const result = await provider
      .payout({
        reference: intent.reference,
        amount: BigInt(intent.amount),
        currency: intent.currency,
        bankCode: payee.bank_code,
        accountNumber: payee.account_number,
        accountName: payee.verified_name,
        narration: intent.purpose.slice(0, 100),
        customer: { name: payee.name, email: owner.email },
      })
      .catch((error: unknown) => ({ kind: 'unknown' as const, message: String(error) }));

    await this.db.transaction(async (tx) => {
      await lockAgent(tx, intent.agent_id);
      const current = await lockIntent(tx, intentId);
      const now = this.now();
      await audit(tx, now, 'system', 'payout.response', intent.agent_id, { intentId, provider: provider.id, ...result });
      // Only a documented pre-payout error releases the money. Anything else waits for the provider.
      if (result.kind === 'rejected' && current.status === 'processing') {
        await this.finish(tx, now, current, 'failed', result.message);
      }
    });
  }

  /** Throws on a bad signature or a processing error, so the provider retries. */
  async handleWebhook(
    providerId: string, rawBody: string, header: (name: string) => string | undefined,
  ): Promise<'applied' | 'duplicate' | 'ignored'> {
    const provider = this.providers.find(providerId);
    if (!provider) throw new UserError('Unknown payment provider.', 404);
    if (!provider.verifyWebhook(rawBody, header(provider.signatureHeader), header)) {
      throw new UserError('Invalid signature.', 401);
    }
    const event = provider.parseWebhook(rawBody);
    if (!event) return 'ignored';

    if (!provider.signsWebhooks) {
      const intent = await one(
        this.db.manager, 'SELECT * FROM payment_intents WHERE reference = $1 AND provider = $2', [event.reference, provider.id],
      );
      if (!intent) return 'ignored';
      if (!(await this.recheck(intent, provider, 'webhook'))) {
        throw new UserError(`${provider.name} could not confirm this yet. Send it again later.`, 502);
      }
      return 'applied';
    }

    return this.db.transaction(async (tx) => {
      const found = await one(tx, 'SELECT id, agent_id FROM payment_intents WHERE reference = $1', [event.reference]);
      if (!found) return 'ignored';
      await lockAgent(tx, found.agent_id);
      const intent = await lockIntent(tx, found.id);
      // One provider's key must never settle a payment that went through another.
      if (intent.provider !== provider.id) return 'ignored';

      // No provider here documents an event id, so the digest of the body identifies a replay.
      const inserted = await one(
        tx,
        `INSERT INTO webhook_events (dedupe_key, raw_json, processed_at, provider) VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING RETURNING id`,
        [createHash('sha256').update(rawBody).digest('hex'), rawBody, this.now(), provider.id],
      );
      if (!inserted) return 'duplicate';
      await this.applyStatus(tx, intent, provider, event.status, event.amount, event.currency, 'webhook');
      return 'applied';
    });
  }

  /** Run on a schedule: finishes anything a crash, timeout or lost webhook left behind. */
  async reconcile(): Promise<void> {
    await this.expireStaleApprovals();
    for (const row of await sql(this.db.manager, `SELECT id FROM payment_intents WHERE status = 'approved'`)) {
      await this.dispatch(row.id);
    }
    for (const row of await sql(this.db.manager, `SELECT * FROM payment_intents WHERE status = 'processing'`)) {
      const provider = this.providers.find(row.provider);
      if (!provider) continue; // Switched off in the settings. The money stays reserved until it is back.
      await this.recheck(row, provider, 'reconcile');
    }
  }

  /** Asks the provider what happened to one payment. False if it could not say. */
  private async recheck(row: Row, provider: PaymentProvider, source: 'reconcile' | 'webhook'): Promise<boolean> {
    const lookup = await provider
      .getPayout(row.reference)
      .catch((error: unknown) => ({ kind: 'unknown' as const, message: String(error) }));
    if (lookup.kind === 'unknown') return false;
    await this.db.transaction(async (tx) => {
      await lockAgent(tx, row.agent_id);
      const intent = await lockIntent(tx, row.id);
      if (lookup.kind === 'found') {
        if (lookup.status !== 'processing') {
          await this.applyStatus(tx, intent, provider, lookup.status, lookup.amount, lookup.currency, source);
        }
        return;
      }
      if (intent.status !== 'processing') return;
      const now = this.now();
      const graceMs = (this.options.notFoundGraceMinutes ?? 30) * 60_000;
      if (now.getTime() - (intent.dispatched_at as Date).getTime() >= graceMs) {
        await this.finish(tx, now, intent, 'failed', `${provider.name} has no record of this payout`);
      }
    });
    return true;
  }

  private async applyStatus(
    tx: Tx, intent: Row, provider: PaymentProvider, status: Exclude<PayoutStatus, 'processing'>, amount: bigint,
    currency: string, source: string,
  ): Promise<void> {
    const now = this.now();
    const target = status === 'success' ? 'succeeded' : status;
    if (intent.status === target) return;
    if (intent.status === 'failed' && target === 'reversed') return; // its budget was already given back
    const matches = amount === BigInt(intent.amount) && currency === intent.currency;
    if (!matches || !canMove(intent.status, target)) {
      // Never guess with money: change nothing and leave a record for the owner.
      await audit(tx, now, 'system', 'payment.conflict', intent.agent_id, {
        intentId: intent.id, source, provider: provider.id, ourStatus: intent.status,
        theirStatus: status, amount, currency,
      });
      return;
    }
    await this.finish(tx, now, intent, target, source);
  }

  private async finish(tx: Tx, now: Date, intent: Row, to: 'succeeded' | 'failed' | 'reversed', detail: string): Promise<void> {
    const late = intent.status === 'failed';
    const posting =
      to === 'succeeded' ? (late ? 'late_settle' : 'settle') : intent.status === 'succeeded' ? 'reverse' : 'release';
    await this.move(tx, intent, to);
    await post(tx, now, posting, toLedger(intent));
    const action = late ? 'payment.late_success' : `payment.${to}`;
    await audit(tx, now, 'system', action, intent.agent_id, { intentId: intent.id, detail });
  }

  private async move(tx: Tx, intent: Row, to: IntentStatus, reasons?: PaymentView['reasons']): Promise<Row> {
    if (!canMove(intent.status, to)) throw new Error(`Payment ${intent.id} cannot go from ${intent.status} to ${to}`);
    const moved = await one(
      tx,
      `UPDATE payment_intents SET status = $2, decision_reasons = coalesce($3::jsonb, decision_reasons)
       WHERE id = $1 RETURNING *`,
      [intent.id, to, reasons ? JSON.stringify(reasons) : null],
    );
    return moved!;
  }

  private async decide(
    tx: Tx, now: Date, agent: Row, payee: Row | undefined, amount: bigint, currency: string, ownerApproved: boolean,
  ): Promise<Decision> {
    return evaluate({
      agentStatus: agent.status,
      policy: await loadPolicy(tx, agent.id),
      payee: payee ? { allowlisted: payee.allowlisted, verifiedName: payee.verified_name } : null,
      amount,
      currency,
      usage: await loadUsage(tx, agent.id, now),
      ownerApproved,
    });
  }
}

async function loadPolicy(tx: Tx, agentId: string): Promise<Policy | null> {
  const p = await one(tx, 'SELECT * FROM policies WHERE agent_id = $1 ORDER BY version DESC LIMIT 1', [agentId]);
  if (!p) return null;
  return {
    version: p.version,
    currency: p.currency,
    perTxnCap: BigInt(p.per_txn_cap),
    dailyBudget: BigInt(p.daily_budget),
    monthlyBudget: BigInt(p.monthly_budget),
    approvalThreshold: BigInt(p.approval_threshold),
    maxTxnsPerHour: p.max_txns_per_hour,
  };
}

/** Budgets reset at midnight in Lagos. Every request uses an hourly slot; a held one uses no budget yet. */
async function loadUsage(tx: Tx, agentId: string, now: Date): Promise<PolicyInput['usage']> {
  const usage = await one(
    tx,
    `WITH used AS (
       SELECT amount, reserved_at FROM payment_intents
       WHERE agent_id = $1 AND status IN ('approved', 'processing', 'succeeded')
     )
     SELECT
       (SELECT coalesce(sum(amount), 0) FROM used WHERE reserved_at >=
         date_trunc('day', $2::timestamptz AT TIME ZONE 'Africa/Lagos') AT TIME ZONE 'Africa/Lagos') AS today,
       (SELECT coalesce(sum(amount), 0) FROM used WHERE reserved_at >=
         date_trunc('month', $2::timestamptz AT TIME ZONE 'Africa/Lagos') AT TIME ZONE 'Africa/Lagos') AS month,
       (SELECT count(*) FROM payment_intents
         WHERE agent_id = $1 AND created_at > $2::timestamptz - interval '1 hour') AS requests`,
    [agentId, now],
  );
  return {
    today: BigInt(usage!.today),
    thisMonth: BigInt(usage!.month),
    requestsLastHour: Number(usage!.requests),
  };
}

async function lockAgent(tx: Tx, agentId: string): Promise<Row> {
  const agent = await one(tx, 'SELECT * FROM agents WHERE id = $1 FOR UPDATE', [agentId]);
  if (!agent) throw new UserError('Agent not found.', 404);
  return agent;
}

async function lockIntent(tx: Tx, intentId: string): Promise<Row> {
  return (await one(tx, 'SELECT * FROM payment_intents WHERE id = $1 FOR UPDATE', [intentId]))!;
}

function toView(row: Row): PaymentView {
  return { intentId: row.id, status: row.status, reasons: row.decision_reasons };
}

function toLedger(row: Row) {
  return { id: row.id as string, agentId: row.agent_id as string, amount: BigInt(row.amount) };
}
