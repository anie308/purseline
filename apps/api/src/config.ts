import { KoraClient, type KoraGateway } from '@agent-wallet/kora-client';
import { MockKora } from '@agent-wallet/kora-client/mock';
import { z } from 'zod';

const Env = z.object({
  DATABASE_URL: z.string().min(1),
  /** "mock" runs without a Kora account and nothing leaves this machine. "live" moves real money. */
  KORA_MODE: z.enum(['sandbox', 'mock', 'live']).default('sandbox'),
  KORA_SECRET_KEY: z.string().optional(),
  /** Its own name, so a live key can never be picked up by test mode, or the other way round. */
  KORA_LIVE_SECRET_KEY: z.string().optional(),
  PORT: z.coerce.number().int().default(4000),
  PUBLIC_URL: z.url().default('http://localhost:4000'),
  RECONCILE_SECONDS: z.coerce.number().positive().default(30),
  /** "console" prints approval links, which can approve payments. For local use only. */
  APPROVAL_LINKS: z.enum(['off', 'console']).default('off'),
});

/** `live` is whether the person ran a live command. Settings alone can never turn on real money. */
export function loadConfig(env: NodeJS.ProcessEnv, live = false) {
  const parsed = Env.safeParse(env);
  if (!parsed.success) throw new Error(`Check your .env file:\n${z.prettifyError(parsed.error)}`);
  const config = parsed.data;
  if (live !== (config.KORA_MODE === 'live')) {
    throw new Error(
      live
        ? 'This is a live command, so .env.live must set KORA_MODE=live.'
        : 'KORA_MODE=live moves real money. Put it in .env.live and run `pnpm start:live` instead.',
    );
  }
  if (live && config.APPROVAL_LINKS === 'console') {
    throw new Error('APPROVAL_LINKS=console prints links that can approve payments. It is not allowed in live mode.');
  }

  let kora: KoraGateway;
  let webhookSecret: string;
  if (config.KORA_MODE === 'mock') {
    const mock = new MockKora();
    mock.autoSettle = true;
    kora = mock;
    webhookSecret = mock.secretKey;
  } else {
    webhookSecret = (live ? config.KORA_LIVE_SECRET_KEY : config.KORA_SECRET_KEY) ?? '';
    kora = new KoraClient({ secretKey: webhookSecret, mode: live ? 'live' : 'test' }); // refuses the wrong kind of key
  }
  return { ...config, kora, webhookSecret };
}
