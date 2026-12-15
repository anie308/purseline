import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer } from './server';

// stdout carries the MCP protocol, so messages for people go to stderr.
const token = process.env.AGENT_WALLET_TOKEN;
if (!token) {
  console.error('Set AGENT_WALLET_TOKEN to the token the owner gave this agent.');
  process.exit(1);
}
try {
  const server = await createMcpServer({ apiUrl: process.env.AGENT_WALLET_URL ?? 'http://localhost:4000', token });
  await server.connect(new StdioServerTransport());
} catch (error) {
  console.error('Could not reach Purseline:', error instanceof Error ? error.message : error);
  process.exit(1);
}
