import { createHash, randomBytes } from 'node:crypto';
import type { DataSource } from 'typeorm';
import type { Policy } from '@agent-wallet/policy-engine';
import type { Mode, PaymentProvider, Providers } from '@agent-wallet/provider';
import { audit, findBrokenAuditEvent } from '../audit/audit';
import { one, sql, type Row, type Tx } from '../db';
import { unavailable, UserError } from '../errors';

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** What an owner can do. Every change is written to the audit log. */
export class OwnerService {
  constructor(
    private readonly db: DataSource,
    private readonly providers: Providers,
    private readonly now: () => Date = () => new Date(),
  ) {}

  get mode(): Mode {
    return this.providers.mode;
  }

  /** The default comes first. */
  listProviders(): { id: string; name: string }[] {
    return this.providers.all.map(({ id, name }) => ({ id, name }));
  }

  private provider(id: string): PaymentProvider {
    const provider = this.providers.find(id);
    if (!provider) throw new UserError('That payment provider is not set up.');
    return provider;
  }

  /** The mode is in the token, so a person or a log reader can tell a live one at a glance. */
  private newToken(kind: 'awo' | 'awt'): string {
    return `${kind}_${this.mode}_${randomBytes(32).toString('base64url')}`;
  }

  /** Like an agent's, the owner's token is returned once and only its hash is stored. */
  async createOwner(name: string, email: string): Promise<{ id: string; token: string }> {
    const token = this.newToken('awo');
    return this.db.transaction(async (tx) => {
      const row = await one(tx, 'INSERT INTO owners (name, email, token_hash) VALUES ($1, $2, $3) RETURNING id', [
        name, email, hashToken(token),
      ]);
      await audit(tx, this.now(), 'system', 'owner.created', null, { ownerId: row!.id });
      return { id: row!.id, token };
    });
  }

  async findOwnerByToken(token: string): Promise<string | undefined> {
    return (await one(this.db.manager, 'SELECT id FROM owners WHERE token_hash = $1', [hashToken(token)]))?.id;
  }

  /** Paused agents can still look things up; the policy engine stops them paying. Revoked ones get nothing. */
  async findAgentByToken(token: string): Promise<string | undefined> {
    const row = await one(
      this.db.manager,
      `SELECT id FROM agents WHERE token_hash = $1 AND status <> 'revoked'`,
      [hashToken(token)],
    );
    return row?.id;
  }

  /** Checks the whole audit chain, not only this owner's part of it. */
  async auditIsIntact(): Promise<boolean> {
    return (await findBrokenAuditEvent(this.db.manager)) === null;
  }

  async listAgents(ownerId: string): Promise<Row[]> {
    return sql(this.db.manager, 'SELECT id, name, status FROM agents WHERE owner_id = $1 ORDER BY name', [ownerId]);
  }

  async listPayees(ownerId: string): Promise<Row[]> {
    return sql(
      this.db.manager,
      `SELECT id, name, bank_code, account_number, verified_name, allowlisted, provider
       FROM payees WHERE owner_id = $1 ORDER BY name`,
      [ownerId],
    );
  }

  async listIntents(ownerId: string, filter: { agentId?: string; status?: string }): Promise<Row[]> {
    return sql(
      this.db.manager,
      `SELECT i.id, i.agent_id, g.name AS agent, i.payee_id, p.name AS payee, i.requested_payee, i.amount, i.currency, i.purpose, i.status,
              i.decision_reasons, i.policy_version, i.reference, i.created_at, i.provider
       FROM payment_intents i JOIN agents g ON g.id = i.agent_id LEFT JOIN payees p ON p.id = i.payee_id
       WHERE g.owner_id = $1 AND ($2::uuid IS NULL OR i.agent_id = $2) AND ($3::text IS NULL OR i.status = $3)
       ORDER BY i.created_at DESC LIMIT 200`,
      [ownerId, filter.agentId ?? null, filter.status ?? null],
    );
  }

  async getAgent(ownerId: string, agentId: string): Promise<Row> {
    const row = await one(
      this.db.manager,
      'SELECT id, name, status FROM agents WHERE id = $1 AND owner_id = $2',
      [agentId, ownerId],
    );
    if (!row) throw new UserError('Agent not found.', 404);
    return row;
  }

  /** One row per posting. Each posting is a matching debit and credit. */
  async listLedger(ownerId: string): Promise<Row[]> {
    return sql(
      this.db.manager,
      `SELECT d.id, d.posting, d.intent_id, d.account AS debit_account, c.account AS credit_account, d.debit AS amount,
              i.currency, g.name AS agent, p.name AS payee, d.created_at
       FROM ledger_entries d
       JOIN ledger_entries c ON c.intent_id = d.intent_id AND c.posting = d.posting AND c.credit > 0
       JOIN agents g ON g.id = d.agent_id
       JOIN payment_intents i ON i.id = d.intent_id
       JOIN payees p ON p.id = i.payee_id
       WHERE d.debit > 0 AND g.owner_id = $1 ORDER BY d.id DESC LIMIT 200`,
      [ownerId],
    );
  }

  async listAudit(ownerId: string, agentId?: string): Promise<Row[]> {
    return sql(
      this.db.manager,
      `SELECT e.id, e.actor, e.action, e.agent_id, g.name AS agent, e.payload_json, e.hash, e.created_at
       FROM audit_events e LEFT JOIN agents g ON g.id = e.agent_id
       WHERE (e.agent_id IN (SELECT id FROM agents WHERE owner_id = $1) OR e.actor = 'owner:' || $1::text)
         AND ($2::uuid IS NULL OR e.agent_id = $2)
       ORDER BY e.id DESC LIMIT 200`,
      [ownerId, agentId ?? null],
    );
  }

  /** The token is returned once and only its hash is stored. */
  async createAgent(ownerId: string, name: string): Promise<{ id: string; token: string }> {
    const token = this.newToken('awt');
    return this.db.transaction(async (tx) => {
      const row = await one(
        tx,
        'INSERT INTO agents (owner_id, name, token_hash) VALUES ($1, $2, $3) RETURNING id',
        [ownerId, name, hashToken(token)],
      );
      await audit(tx, this.now(), `owner:${ownerId}`, 'agent.created', row!.id, { name });
      return { id: row!.id, token };
    });
  }

  async setAgentStatus(ownerId: string, agentId: string, status: 'active' | 'paused' | 'revoked'): Promise<void> {
    await this.db.transaction(async (tx) => {
      const agent = await lockOwnAgent(tx, ownerId, agentId);
      if (agent.status === 'revoked') throw new UserError('A revoked agent cannot be changed.', 409);
      await tx.query('UPDATE agents SET status = $2 WHERE id = $1', [agentId, status]);
      const change = { from: agent.status, to: status };
      await audit(tx, this.now(), `owner:${ownerId}`, 'agent.status_changed', agentId, change);
    });
  }

  async setPolicy(ownerId: string, agentId: string, policy: Omit<Policy, 'version'>): Promise<number> {
    return this.db.transaction(async (tx) => {
      await lockOwnAgent(tx, ownerId, agentId);
      const last = await one(tx, 'SELECT max(version) AS version FROM policies WHERE agent_id = $1', [agentId]);
      const version = (last?.version ?? 0) + 1;
      await tx.query(
        `INSERT INTO policies (agent_id, version, currency, per_txn_cap, daily_budget, monthly_budget,
                               approval_threshold, max_txns_per_hour)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          agentId, version, policy.currency, policy.perTxnCap.toString(), policy.dailyBudget.toString(),
          policy.monthlyBudget.toString(), policy.approvalThreshold.toString(), policy.maxTxnsPerHour,
        ],
      );
      await audit(tx, this.now(), `owner:${ownerId}`, 'policy.set', agentId, { ...policy, version });
      return version;
    });
  }

  /** Checks the account name with the provider first, so the owner sees it before allowing payments. */
  async addPayee(
    ownerId: string,
    payee: { name: string; bankCode: string; accountNumber: string; currency: string; provider?: string },
  ): Promise<{ id: string; verifiedName: string; provider: string }> {
    const provider = payee.provider === undefined ? this.providers.default : this.provider(payee.provider);
    const taken = await one(
      this.db.manager,
      'SELECT id FROM payees WHERE owner_id = $1 AND bank_code = $2 AND account_number = $3',
      [ownerId, payee.bankCode, payee.accountNumber],
    );
    if (taken) throw new UserError('You already added this account.', 409);
    const verifiedName = await provider.resolveAccount(payee.bankCode, payee.accountNumber, payee.currency)
      .catch(unavailable(provider.name));
    if (verifiedName === null) {
      throw new UserError(
        `${provider.name} could not find this account, so it was not added. Check the bank code and account number.`,
      );
    }
    return this.db.transaction(async (tx) => {
      const row = await one(
        tx,
        `INSERT INTO payees (owner_id, name, bank_code, account_number, verified_name, provider)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [ownerId, payee.name, payee.bankCode, payee.accountNumber, verifiedName, provider.id],
      );
      const payload = { payeeId: row!.id, ...payee, verifiedName, provider: provider.id };
      await audit(tx, this.now(), `owner:${ownerId}`, 'payee.added', null, payload);
      return { id: row!.id, verifiedName, provider: provider.name };
    });
  }

  /**
   * Pays this account through another provider from now on. Agents cannot pay it until the owner allows it again, because
   * the new provider may give a different account name.
   */
  async setPayeeProvider(ownerId: string, payeeId: string, providerId: string): Promise<{ verifiedName: string; provider: string }> {
    const provider = this.provider(providerId);
    const payee = await one(this.db.manager, 'SELECT * FROM payees WHERE id = $1 AND owner_id = $2', [payeeId, ownerId]);
    if (!payee) throw new UserError('Payee not found.', 404);
    if (payee.provider === providerId) throw new UserError(`This payee already uses ${provider.name}.`, 409);
    const verifiedName = await provider.resolveAccount(payee.bank_code, payee.account_number, 'NGN')
      .catch(unavailable(provider.name));
    if (verifiedName === null) {
      throw new UserError(
        `${provider.name} could not find this account, so nothing changed. It may use a different code for this bank.`,
      );
    }
    await this.db.transaction(async (tx) => {
      await tx.query('UPDATE payees SET provider = $2, verified_name = $3, allowlisted = false WHERE id = $1', [
        payeeId, providerId, verifiedName,
      ]);
      await audit(tx, this.now(), `owner:${ownerId}`, 'payee.provider_changed', null, {
        payeeId, from: payee.provider, to: providerId, verifiedName,
      });
    });
    return { verifiedName, provider: provider.name };
  }

  /**
   * Accounts agents have suggested. `nameInUse` marks one that shares a name with a payee the owner already has,
   * which is what a fake "our bank details changed" message looks like.
   */
  async listPayeeRequests(ownerId: string): Promise<Row[]> {
    return sql(
      this.db.manager,
      `SELECT r.id, g.name AS agent, r.name, r.bank_code, r.account_number, r.verified_name, r.reason, r.created_at, r.provider,
              EXISTS (SELECT 1 FROM payees p WHERE p.owner_id = r.owner_id AND lower(trim(p.name)) = lower(trim(r.name))
                        AND (p.bank_code, p.account_number) <> (r.bank_code, r.account_number)) AS name_in_use
       FROM payee_requests r JOIN agents g ON g.id = r.agent_id
       WHERE r.owner_id = $1 AND r.status = 'pending' ORDER BY r.created_at`,
      [ownerId],
    );
  }

  /** Accepting adds the account to the payees and lets agents pay it, within their limits. */
  async decidePayeeRequest(ownerId: string, requestId: string, choice: 'accept' | 'refuse'): Promise<void> {
    await this.db.transaction(async (tx) => {
      const request = await one(
        tx, 'SELECT * FROM payee_requests WHERE id = $1 AND owner_id = $2 FOR UPDATE', [requestId, ownerId],
      );
      if (!request) throw new UserError('Suggestion not found.', 404);
      if (request.status !== 'pending') throw new UserError('You already answered this suggestion.', 409);
      const now = this.now();
      const status = choice === 'accept' ? 'accepted' : 'refused';
      await tx.query('UPDATE payee_requests SET status = $2, decided_at = $3 WHERE id = $1', [requestId, status, now]);
      let payeeId: string | null = null;
      if (choice === 'accept') {
        // The owner may have added the same account by hand since. Keep their name for it.
        const payee = await one(
          tx,
          `INSERT INTO payees (owner_id, name, bank_code, account_number, verified_name, provider, allowlisted)
           VALUES ($1, $2, $3, $4, $5, $6, true)
           ON CONFLICT (owner_id, bank_code, account_number) DO UPDATE SET allowlisted = true RETURNING id`,
          [ownerId, request.name, request.bank_code, request.account_number, request.verified_name, request.provider],
        );
        payeeId = payee!.id;
      }
      await audit(tx, now, `owner:${ownerId}`, `payee.request_${status}`, request.agent_id, { requestId, payeeId });
    });
  }

  async allowPayee(ownerId: string, payeeId: string, allowlisted = true): Promise<void> {
    await this.db.transaction(async (tx) => {
      const row = await one(
        tx,
        'UPDATE payees SET allowlisted = $3 WHERE id = $1 AND owner_id = $2 RETURNING id',
        [payeeId, ownerId, allowlisted],
      );
      if (!row) throw new UserError('Payee not found.', 404);
      await audit(tx, this.now(), `owner:${ownerId}`, 'payee.allowlist_changed', null, { payeeId, allowlisted });
    });
  }
}

async function lockOwnAgent(tx: Tx, ownerId: string, agentId: string): Promise<Row> {
  const agent = await one(tx, 'SELECT * FROM agents WHERE id = $1 AND owner_id = $2 FOR UPDATE', [agentId, ownerId]);
  if (!agent) throw new UserError('Agent not found.', 404);
  return agent;
}
