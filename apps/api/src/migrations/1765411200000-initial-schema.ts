import type { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialSchema1765411200000 implements MigrationInterface {
  name = 'InitialSchema1765411200000';

  async up(db: QueryRunner): Promise<void> {
    await db.query(`
      CREATE TABLE owners (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL,
        email text NOT NULL,
        token_hash text NOT NULL UNIQUE,
        whatsapp_number text
      );

      CREATE TABLE agents (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id uuid NOT NULL REFERENCES owners,
        name text NOT NULL,
        token_hash text NOT NULL UNIQUE,
        status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'revoked'))
      );

      CREATE TABLE policies (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        agent_id uuid NOT NULL REFERENCES agents,
        version int NOT NULL,
        currency text NOT NULL,
        per_txn_cap bigint NOT NULL CHECK (per_txn_cap >= 0),
        daily_budget bigint NOT NULL CHECK (daily_budget >= 0),
        monthly_budget bigint NOT NULL CHECK (monthly_budget >= 0),
        approval_threshold bigint NOT NULL CHECK (approval_threshold >= 0),
        max_txns_per_hour int NOT NULL CHECK (max_txns_per_hour >= 0),
        UNIQUE (agent_id, version)
      );

      CREATE TABLE payees (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_id uuid NOT NULL REFERENCES owners,
        name text NOT NULL,
        bank_code text NOT NULL,
        account_number text NOT NULL,
        verified_name text,
        allowlisted boolean NOT NULL DEFAULT false,
        UNIQUE (owner_id, bank_code, account_number)
      );

      CREATE TABLE payment_intents (
        id uuid PRIMARY KEY,
        agent_id uuid NOT NULL REFERENCES agents,
        payee_id uuid REFERENCES payees,
        requested_payee text NOT NULL,
        amount bigint NOT NULL,
        currency text NOT NULL,
        purpose text NOT NULL,
        idempotency_key text NOT NULL,
        status text NOT NULL CHECK (status IN
          ('requested', 'held', 'approved', 'denied', 'processing', 'succeeded', 'failed')),
        decision text NOT NULL CHECK (decision IN ('allow', 'hold', 'deny')),
        decision_reasons jsonb NOT NULL,
        policy_version int,
        reference text NOT NULL UNIQUE,
        created_at timestamptz NOT NULL,
        reserved_at timestamptz,
        dispatched_at timestamptz,
        UNIQUE (agent_id, idempotency_key)
      );
      CREATE INDEX ON payment_intents (agent_id, reserved_at);
      CREATE INDEX ON payment_intents (agent_id, created_at);
      CREATE INDEX ON payment_intents (status);

      CREATE TABLE approvals (
        id uuid PRIMARY KEY,
        intent_id uuid NOT NULL UNIQUE REFERENCES payment_intents,
        token_hash text NOT NULL UNIQUE,
        expires_at timestamptz NOT NULL,
        channel text,
        decided_by text,
        decision text CHECK (decision IN ('approve', 'deny', 'expired')),
        decided_at timestamptz
      );

      CREATE TABLE ledger_entries (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        agent_id uuid NOT NULL REFERENCES agents,
        intent_id uuid NOT NULL REFERENCES payment_intents,
        posting text NOT NULL CHECK (posting IN ('reserve', 'settle', 'release', 'late_settle')),
        account text NOT NULL CHECK (account IN ('budget', 'reserved', 'spent')),
        debit bigint NOT NULL CHECK (debit >= 0),
        credit bigint NOT NULL CHECK (credit >= 0),
        created_at timestamptz NOT NULL,
        CHECK ((debit = 0) <> (credit = 0)),
        UNIQUE (intent_id, posting, account)
      );

      CREATE TABLE audit_events (
        id bigint PRIMARY KEY,
        actor text NOT NULL,
        action text NOT NULL,
        agent_id uuid,
        payload_json text NOT NULL,
        prev_hash text NOT NULL,
        hash text NOT NULL UNIQUE,
        created_at timestamptz NOT NULL
      );

      CREATE TABLE webhook_events (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        dedupe_key text NOT NULL UNIQUE,
        raw_json text NOT NULL,
        processed_at timestamptz NOT NULL
      );

      -- Double entry: each posting must balance by the time its transaction commits.
      CREATE FUNCTION check_posting_balances() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (SELECT sum(debit) <> sum(credit) FROM ledger_entries
            WHERE intent_id = NEW.intent_id AND posting = NEW.posting) THEN
          RAISE EXCEPTION 'ledger posting % for intent % does not balance', NEW.posting, NEW.intent_id;
        END IF;
        RETURN NULL;
      END $$;
      CREATE CONSTRAINT TRIGGER ledger_balances AFTER INSERT ON ledger_entries
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_posting_balances();

      CREATE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
      END $$;
      CREATE TRIGGER append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON ledger_entries
        FOR EACH STATEMENT EXECUTE FUNCTION refuse_change();
      CREATE TRIGGER append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_events
        FOR EACH STATEMENT EXECUTE FUNCTION refuse_change();
      CREATE TRIGGER append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON policies
        FOR EACH STATEMENT EXECUTE FUNCTION refuse_change();
    `);
  }

  async down(): Promise<void> {
    throw new Error('The initial schema holds the audit trail and cannot be rolled back.');
  }
}
