import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Which payment provider each payee and payment uses, and payments whose money came back. */
export class Providers1765843200000 implements MigrationInterface {
  name = 'Providers1765843200000';

  async up(db: QueryRunner): Promise<void> {
    await db.query(`
      -- Kora was the only provider before this migration.
      ALTER TABLE payees ADD COLUMN provider text NOT NULL DEFAULT 'kora';
      ALTER TABLE payees ALTER COLUMN provider DROP DEFAULT;
      ALTER TABLE payee_requests ADD COLUMN provider text NOT NULL DEFAULT 'kora';
      ALTER TABLE payee_requests ALTER COLUMN provider DROP DEFAULT;
      ALTER TABLE webhook_events ADD COLUMN provider text NOT NULL DEFAULT 'kora';
      ALTER TABLE webhook_events ALTER COLUMN provider DROP DEFAULT;

      -- Empty when the payee was unknown, so there was nobody to send through.
      ALTER TABLE payment_intents ADD COLUMN provider text;
      UPDATE payment_intents SET provider = 'kora' WHERE payee_id IS NOT NULL;
      ALTER TABLE payment_intents ADD CONSTRAINT payment_intents_provider_check
        CHECK (provider IS NOT NULL OR status = 'denied');

      ALTER TABLE payment_intents DROP CONSTRAINT payment_intents_status_check;
      ALTER TABLE payment_intents ADD CONSTRAINT payment_intents_status_check CHECK (status IN
        ('requested', 'held', 'approved', 'denied', 'processing', 'succeeded', 'failed', 'cancelled', 'reversed'));
      ALTER TABLE ledger_entries DROP CONSTRAINT ledger_entries_posting_check;
      ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_posting_check
        CHECK (posting IN ('reserve', 'settle', 'release', 'late_settle', 'reverse'));
    `);
  }

  async down(): Promise<void> {
    throw new Error('This would lose which provider moved the money, so it cannot be rolled back.');
  }
}
