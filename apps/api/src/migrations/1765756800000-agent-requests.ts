import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Payees an agent suggests, payments it takes back before the owner answers, and the test or live mark. */
export class AgentRequests1765756800000 implements MigrationInterface {
  name = 'AgentRequests1765756800000';

  async up(db: QueryRunner): Promise<void> {
    await db.query(`
      -- Kept apart from payees, so nothing an agent writes is ever in the list it can pay.
      CREATE TABLE payee_requests (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id uuid NOT NULL REFERENCES owners,
        agent_id uuid NOT NULL REFERENCES agents,
        name text NOT NULL,
        bank_code text NOT NULL,
        account_number text NOT NULL,
        verified_name text NOT NULL,
        reason text NOT NULL,
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'refused')),
        created_at timestamptz NOT NULL,
        decided_at timestamptz,
        -- One request per account, so an agent cannot keep asking after a refusal.
        UNIQUE (owner_id, bank_code, account_number)
      );
      CREATE INDEX ON payee_requests (agent_id, status);

      ALTER TABLE payment_intents DROP CONSTRAINT payment_intents_status_check;
      ALTER TABLE payment_intents ADD CONSTRAINT payment_intents_status_check CHECK (status IN
        ('requested', 'held', 'approved', 'denied', 'processing', 'succeeded', 'failed', 'cancelled'));
      ALTER TABLE approvals DROP CONSTRAINT approvals_decision_check;
      ALTER TABLE approvals ADD CONSTRAINT approvals_decision_check
        CHECK (decision IN ('approve', 'deny', 'expired', 'cancelled'));

      -- One row, set once. See mode.ts.
      CREATE TABLE wallet_mode (
        only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
        mode text NOT NULL CHECK (mode IN ('test', 'live')),
        claimed_at timestamptz NOT NULL
      );
      CREATE TRIGGER append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON wallet_mode
        FOR EACH STATEMENT EXECUTE FUNCTION refuse_change();
      -- Live mode did not exist before this migration, so a database already in use is a test one.
      INSERT INTO wallet_mode (mode, claimed_at) SELECT 'test', now() WHERE EXISTS (SELECT 1 FROM owners);
    `);
  }

  async down(): Promise<void> {
    throw new Error('This would lose decisions the audit log refers to, so it cannot be rolled back.');
  }
}
