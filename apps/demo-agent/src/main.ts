import { fileURLToPath } from 'node:url';
import { parseArgs, stripVTControlCharacters, styleText } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { callWallet, runAgent, type Step } from './agent';
import { FAKE_INVOICE } from './world';

parseArgs({ options: {} }); // refuses unknown arguments

const token = process.env.AGENT_WALLET_TOKEN;
if (token?.startsWith('awt_live_')) fail('The demo buys made-up stock, so it only runs in test mode. Use a test token.');
if (!token) fail('Set AGENT_WALLET_TOKEN in .env to the agent token that `pnpm seed` printed.');

const OUTCOMES: Record<string, string> = {
  processing: 'allowed, and sent.',
  completed: 'paid and confirmed.',
  pending_approval: 'held. Approve or deny it at http://localhost:3000',
  denied: 'denied. No money moved.',
  cancelled: 'cancelled. No money moved.',
  failed: 'the payment failed.',
  reversed: 'the money was sent, then came back.',
};

const runId = Date.now().toString(36).toUpperCase();
const wallet = new Client({ name: 'demo-procurement-agent', version: '0.1.0' });

try {
  // The wallet server gets the agent's token and nothing else: no payment provider key and no Claude key.
  await wallet.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        '--import', import.meta.resolve('tsx'),
        fileURLToPath(new URL('../../mcp-server/src/main.ts', import.meta.url)),
      ],
      env: { AGENT_WALLET_TOKEN: token, AGENT_WALLET_URL: process.env.AGENT_WALLET_URL ?? 'http://localhost:4000' },
    }),
  );
} catch {
  fail('Could not connect to Purseline. Check that `pnpm start` is running and the token is right.');
}

const { mode } = JSON.parse(await callWallet(wallet, 'get_spending_limits', {})) as { mode?: string };
if (mode !== 'test') fail('The demo only runs in test mode, and this Purseline is not in it.');

try {
  heading('The agent starts its morning restock');
  await runAgent({ claude: new Anthropic(), wallet, runId, onStep: show });

  // Claude usually spots the fake invoice and refuses. This shows what happens if an agent does not.
  heading('What if the agent had believed that email?');
  say('This script, not Claude, now asks the wallet to pay the account in the fake invoice.');
  const { amount, account_number } = FAKE_INVOICE;
  const answer = JSON.parse(
    await callWallet(wallet, 'pay_supplier', {
      payee_id: account_number, amount, purpose: 'Delivery fee, invoice 2291', idempotency_key: `FAKE-${runId}`,
    }),
  ) as { outcome: string; reasons: { message: string }[] };
  say(`${answer.outcome.toUpperCase()}: ${answer.reasons.map((r) => r.message).join(' ')}`);
  say('It is in the audit log at http://localhost:3000/audit.');
} catch (error) {
  if (error instanceof Anthropic.AuthenticationError || (error instanceof Anthropic.AnthropicError && !(error instanceof Anthropic.APIError))) {
    fail(`Claude is not signed in. Run \`ant auth login\`, or set ANTHROPIC_API_KEY in .env.\n${error.message}`);
  }
  if (error instanceof Anthropic.RateLimitError) fail('Claude is rate limited. Wait a minute, then run this again.');
  if (error instanceof Anthropic.APIError) fail(`Claude could not answer: ${error.message}`);
  fail(error instanceof Error ? error.message : String(error));
} finally {
  await wallet.close();
}

function show(step: Step): void {
  if (step.kind === 'says') return say(step.text);
  if (step.kind === 'payment') {
    const text = OUTCOMES[step.outcome] ?? step.outcome;
    return console.log(styleText(step.outcome === 'completed' ? 'cyan' : 'yellow', `  Wallet: ${text}\n`));
  }
  const details = Object.entries(step.input).map(([name, value]) => `${name}: ${String(value)}`).join(', ');
  console.log(styleText('dim', `  ${step.tool}${details ? `  ${stripVTControlCharacters(details)}` : ''}`));
}

function heading(text: string): void {
  console.log(`\n${styleText('bold', text)}\n`);
}

function say(text: string): void {
  console.log(`${stripVTControlCharacters(text)}\n`);
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
