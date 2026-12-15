// The live dashboard gets its own port and only the live API's address, never a provider's key.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const next = createRequire(import.meta.url).resolve('next/dist/bin/next');
const env = { ...process.env, AGENT_WALLET_URL: process.env.AGENT_WALLET_LIVE_URL ?? 'http://localhost:4001' };
spawn(process.execPath, [next, 'start', '-p', '3001', '-H', '127.0.0.1'], { stdio: 'inherit', env })
  .on('exit', (code) => process.exit(code ?? 1));
