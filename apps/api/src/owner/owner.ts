import { createHash, randomBytes } from 'node:crypto';
import type { DataSource } from 'typeorm';
import type { KoraGateway } from '@agent-wallet/kora-client';
import type { Policy } from '@agent-wallet/policy-engine';
import { audit, findBrokenAuditEvent } from '../audit/audit';
import { one, sql, type Row, type Tx } from '../db';
import { koraUnavailable, UserError } from '../errors';

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** What an owner can do. Every change is written to the audit log. */
export class OwnerService {
  constructor(
    private readonly db: DataSource,
    private readonly kora: KoraGateway,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Like an agent's, the owner's token is returned once and only its hash is stored. */
  async createOwner(name: string, email: string): Promise<{ id: string; token: string }> {
    const token = `awo_${randomBytes(32).toString('base64url')}`;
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
      `SELECT id, name, bank_code, account_number, verified_name, allowlisted
       FROM payees WHERE owner_id = $1 ORDER BY name`,
      [ownerId],
    );
  }

  async listIntents(ownerId: string, filter: { agentId?: string; status?: string }): Promise<Row[]> {
    return sql(
      this.db.manager,
      `SELECT i.id, i.agent_id, g.name AS agent, i.payee_id, p.name AS payee, i.requested_payee, i.amount, i.currency, i.purpose, i.status,
              i.decision_reasons, i.policy_version, i.reference, i.created_at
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
    const token = `awt_${randomBytes(32).toString('base64url')}`;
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

  /** Checks the account name with Kora first, so the owner sees it before allowing payments. */
  async addPayee(
    ownerId: string,
    payee: { name: string; bankCode: string; accountNumber: string; currency: string },
  ): Promise<{ id: string; verifiedName: string | null }> {
    const taken = await one(
      this.db.manager,
      'SELECT id FROM payees WHERE owner_id = $1 AND bank_code = $2 AND account_number = $3',
      [ownerId, payee.bankCode, payee.accountNumber],
    );
    if (taken) throw new UserError('You already added this account.', 409);
    const verifiedName = await this.kora.resolveAccount(payee.bankCode, payee.accountNumber, payee.currency)
      .catch(koraUnavailable);
    if (verifiedName === null) {
      throw new UserError('Kora could not find this account, so it was not added. Check the bank code and account number.');
    }
    return this.db.transaction(async (tx) => {
      const row = await one(
        tx,
        `INSERT INTO payees (owner_id, name, bank_code, account_number, verified_name)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [ownerId, payee.name, payee.bankCode, payee.accountNumber, verifiedName],
      );
      const payload = { payeeId: row!.id, ...payee, verifiedName };
      await audit(tx, this.now(), `owner:${ownerId}`, 'payee.added', null, payload);
      return { id: row!.id, verifiedName };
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
