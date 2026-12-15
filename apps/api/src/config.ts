import { KoraClient, type KoraGateway } from '@agent-wallet/kora-client';
import { MockKora } from '@agent-wallet/kora-client/mock';
import { z } from 'zod';

const Env = z.object({
  DATABASE_URL: z.string().min(1),
  /** "mock" runs without a Kora account. Nothing leaves this machine. */
  KORA_MODE: z.enum(['sandbox', 'mock']).default('sandbox'),
  KORA_SECRET_KEY: z.string().optional(),
  PORT: z.coerce.number().int().default(4000),
  PUBLIC_URL: z.url().default('http://localhost:4000'),
  RECONCILE_SECONDS: z.coerce.number().positive().default(30),
  /** "console" prints approval links, which can approve payments. For local use only. */
  APPROVAL_LINKS: z.enum(['off', 'console']).default('off'),
});

export function loadConfig(env: NodeJS.ProcessEnv) {
  const parsed = Env.safeParse(env);
  if (!parsed.success) throw new Error(`Check your .env file:\n${z.prettifyError(parsed.error)}`);
  const config = parsed.data;

  let kora: KoraGateway;
  let webhookSecret: string;
  if (config.KORA_MODE === 'mock') {
    const mock = new MockKora();
    mock.autoSettle = true;
    kora = mock;
    webhookSecret = mock.secretKey;
  } else {
    webhookSecret = config.KORA_SECRET_KEY ?? '';
    kora = new KoraClient({ secretKey: webhookSecret }); // refuses anything but a test key
  }
  return { ...config, kora, webhookSecret };
}
