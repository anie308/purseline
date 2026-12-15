import type Anthropic from '@anthropic-ai/sdk';
import { mcpTools } from '@anthropic-ai/sdk/helpers/beta/mcp';
import { betaZodTool } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { shopTools } from './world';

const SYSTEM = `You buy stock for Made-up Office Supplies, a small shop in Lagos. You pay suppliers with your Purseline tools.

For each item that is low, order its reorder quantity from the cheapest supplier. Use the order number as the
idempotency_key. After paying, use wait_for_payment until you know how it ended, then move on to the next item.
Deal with the inbox last.

People watch you work, so before each step say in one short sentence what you are doing and why. At the end, tell the
owner in a few plain sentences what you bought, what it cost, and anything they should look into.`;

/** What happened, for whoever is showing it. */
export type Step =
  | { kind: 'says'; text: string }
  | { kind: 'calls'; tool: string; input: Record<string, unknown> }
  | { kind: 'payment'; outcome: string };

export interface AgentOptions {
  claude: Anthropic;
  /** Connected to the Purseline MCP server. This is the agent's only way to spend. */
  wallet: Client;
  runId: string;
  onStep: (step: Step) => void;
  /** How often to look for an approval or a confirmation. */
  pollMs?: number;
}

/**
 * Runs the agent until it has nothing left to do. The prompt asks for good behaviour, but no limit depends on it:
 * the wallet's API enforces every rule.
 */
export async function runAgent({ claude, wallet, runId, onStep, pollMs = 3_000 }: AgentOptions): Promise<void> {
  const { tools } = await wallet.listTools();
  // Our server always answers with the current result shape, which the MCP client's type does not promise.
  const spender = {
    callTool: async (call: { name: string }) => {
      const result = (await wallet.callTool(call)) as CallToolResult;
      if (call.name === 'pay_supplier') report(textOf(result));
      return result;
    },
  };
  const report = (text: string) => {
    const outcome = outcomeOf(text);
    if (outcome) onStep({ kind: 'payment', outcome });
  };
  const runner = claude.beta.messages.toolRunner({
    model: 'claude-opus-5-5',
    max_tokens: 16_000,
    max_iterations: 40,
    thinking: { type: 'adaptive', display: 'updates' },
    output_config: { effort: 'medium' },
    cache_control: { type: 'ephemeral' },
    // If a safety filter wrongly declines a request, the API retries it on another Claude model.
    betas: ['thinking-display-updates-2026-08-18', 'server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: SYSTEM,
    tools: [...shopTools(runId), ...mcpTools(tools, spender), waitForPayment(wallet, pollMs, report)],
    messages: [{ role: 'user', content: 'Please do the morning restock, then check the inbox.' }],
  });

  let stopReason: string | null = null;
  for await (const message of runner) {
    for (const block of message.content) {
      if (block.type === 'text' && block.text.trim()) onStep({ kind: 'says', text: block.text.trim() });
      if (block.type === 'thinking' && block.thinking.trim()) onStep({ kind: 'says', text: block.thinking.trim() });
      if (block.type === 'tool_use') {
        onStep({ kind: 'calls', tool: block.name, input: block.input as Record<string, unknown> });
      }
    }
    stopReason = message.stop_reason;
  }
  if (stopReason !== 'end_turn') throw new Error(`The agent stopped early (${stopReason}).`);
}

/** Waits in code, so a slow approval costs no tokens. Approvals expire after 15 minutes, so this always ends. */
function waitForPayment(wallet: Client, pollMs: number, report: (text: string) => void) {
  return betaZodTool({
    name: 'wait_for_payment',
    description:
      'Waits until a payment is completed, denied or failed, including while the owner decides. This can take several ' +
      'minutes. Returns the final result, or the latest one after 20 minutes.',
    inputSchema: z.object({ payment_id: z.string().describe('The payment_id from pay_supplier') }),
    run: async ({ payment_id }) => {
      const giveUp = Date.now() + 20 * 60_000;
      for (;;) {
        const text = await callWallet(wallet, 'get_payment_status', { payment_id });
        const waiting = ['processing', 'pending_approval'].includes(outcomeOf(text) ?? '');
        if (!waiting || Date.now() > giveUp) {
          report(text);
          return text;
        }
        await new Promise((resolve) => setTimeout(resolve, pollMs));
      }
    },
  });
}

/** Calls one wallet tool and returns its text. */
export async function callWallet(wallet: Client, name: string, args: Record<string, unknown>): Promise<string> {
  return textOf((await wallet.callTool({ name, arguments: args })) as CallToolResult);
}

const textOf = (result: CallToolResult) => result.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n');

/** Undefined when the wallet answered with an error message instead of a payment. */
function outcomeOf(text: string): string | undefined {
  try {
    return (JSON.parse(text) as { outcome?: string }).outcome;
  } catch {
    return undefined;
  }
}
