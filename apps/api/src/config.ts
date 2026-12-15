import { FlutterwaveClient } from '@agent-wallet/flutterwave-client';
import { MockFlutterwave } from '@agent-wallet/flutterwave-client/mock';
import { KoraClient } from '@agent-wallet/kora-client';
import { MockKora } from '@agent-wallet/kora-client/mock';
import { NombaClient } from '@agent-wallet/nomba-client';
import { MockNomba } from '@agent-wallet/nomba-client/mock';
import { PaystackClient } from '@agent-wallet/paystack-client';
import { MockPaystack } from '@agent-wallet/paystack-client/mock';
import { Providers, type PaymentProvider } from '@agent-wallet/provider';
import type { MockProvider } from '@agent-wallet/provider/mock';
import { z } from 'zod';

const Env = z.object({
  DATABASE_URL: z.string().min(1),
  /** "mock" runs without a Kora account and nothing leaves this machine. "live" moves real money. */
  KORA_MODE: z.enum(['sandbox', 'mock', 'live', 'off']).default('sandbox'),
  KORA_SECRET_KEY: z.string().optional(),
  /** Its own name, so a live key can never be picked up by test mode, or the other way round. */
  KORA_LIVE_SECRET_KEY: z.string().optional(),
  /** Test only. These have no live setting, because none has been proved in its own test mode yet. */
  PAYSTACK_MODE: z.enum(['off', 'sandbox', 'mock']).default('off'),
  PAYSTACK_SECRET_KEY: z.string().optional(),
  FLUTTERWAVE_MODE: z.enum(['off', 'sandbox', 'mock']).default('off'),
  FLUTTERWAVE_SECRET_KEY: z.string().optional(),
  /** The secret hash from Flutterwave's webhook settings. Optional, because status checks work without webhooks. */
  FLUTTERWAVE_WEBHOOK_HASH: z.string().optional(),
  NOMBA_MODE: z.enum(['off', 'sandbox', 'mock']).default('off'),
  NOMBA_ACCOUNT_ID: z.string().optional(),
  NOMBA_CLIENT_ID: z.string().optional(),
  NOMBA_CLIENT_SECRET: z.string().optional(),
  /** The signature key from Nomba's webhook settings. Optional, like the hash above. */
  NOMBA_WEBHOOK_KEY: z.string().optional(),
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
  const testOnly = [['Paystack', 'PAYSTACK_MODE'], ['Flutterwave', 'FLUTTERWAVE_MODE'], ['Nomba', 'NOMBA_MODE']] as const;
  for (const [name, setting] of testOnly) {
    if (live && config[setting] !== 'off') {
      throw new Error(`${name} only works in test mode for now. Remove ${setting} from .env.live.`);
    }
  }

  const all: PaymentProvider[] = [];
  if (config.KORA_MODE === 'mock') {
    all.push(settling(new MockKora()));
  } else if (config.KORA_MODE !== 'off') {
    const secretKey = (live ? config.KORA_LIVE_SECRET_KEY : config.KORA_SECRET_KEY) ?? '';
    all.push(new KoraClient({ secretKey, mode: live ? 'live' : 'test' })); // refuses the wrong kind of key
  }
  if (config.PAYSTACK_MODE === 'mock') {
    all.push(settling(new MockPaystack()));
  } else if (config.PAYSTACK_MODE === 'sandbox') {
    all.push(new PaystackClient({ secretKey: config.PAYSTACK_SECRET_KEY ?? '' })); // refuses a live key
  }
  if (config.FLUTTERWAVE_MODE === 'mock') {
    all.push(settling(new MockFlutterwave()));
  } else if (config.FLUTTERWAVE_MODE === 'sandbox') {
    all.push(new FlutterwaveClient({
      secretKey: config.FLUTTERWAVE_SECRET_KEY ?? '', // refuses a live key
      webhookHash: config.FLUTTERWAVE_WEBHOOK_HASH,
    }));
  }
  if (config.NOMBA_MODE === 'mock') {
    all.push(settling(new MockNomba()));
  } else if (config.NOMBA_MODE === 'sandbox') {
    all.push(new NombaClient({ // only calls Nomba's sandbox, which refuses live keys
      accountId: config.NOMBA_ACCOUNT_ID ?? '',
      clientId: config.NOMBA_CLIENT_ID ?? '',
      clientSecret: config.NOMBA_CLIENT_SECRET ?? '',
      webhookKey: config.NOMBA_WEBHOOK_KEY,
    }));
  }
  if (all.length === 0) {
    throw new Error('KORA_MODE, PAYSTACK_MODE, FLUTTERWAVE_MODE and NOMBA_MODE are all off. Turn one on in .env.');
  }
  return { ...config, providers: new Providers(...all) };
}

/** A local server gets no webhooks, so a mock finishes its payouts when asked about them. */
function settling(mock: MockProvider): MockProvider {
  mock.autoSettle = true;
  return mock;
}
