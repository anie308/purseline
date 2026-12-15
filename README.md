# AskOga: an agent wallet for Kora (unofficial)

"Oga" is Nigerian Pidgin for boss. For the big payments, the agent has to ask. The code still uses the working name
`agent-wallet` for packages and settings.

Let AI agents spend money through Kora's public API, inside limits a human sets and can audit.

> **Not affiliated with or endorsed by Kora.** Built independently on Kora's public API docs. Sandbox only: the
> client refuses any key that does not start with `sk_test_`.

## Status

Built: the policy engine, payments, approvals, ledger, audit log, webhooks and reconciliation, the HTTP API, the MCP
server with five tools, the owner dashboard, and a demo agent.

Not built yet: WhatsApp messages.

## Run it

Needs Node 22+, pnpm and a Postgres database. `docker compose -f infra/docker-compose.yml up -d` gives you one.

1. `pnpm install`
2. Copy `.env.example` to `.env`. It starts in mock mode, which needs no Kora account.
3. `pnpm seed` creates a made-up business and prints an owner token and an agent token.
4. `pnpm start` runs the API on http://localhost:4000.
5. In another terminal, `pnpm dashboard` runs the dashboard on http://localhost:3000. Sign in with the owner token.

Then connect an agent. For any MCP client that starts local servers:

```json
{
  "mcpServers": {
    "agent-wallet": {
      "command": "pnpm",
      "args": ["--silent", "--dir", "/path/to/agent-wallet/apps/mcp-server", "start"],
      "env": { "AGENT_WALLET_TOKEN": "awt_..." }
    }
  }
}
```

To use Kora's sandbox, set `KORA_MODE=sandbox` and your test key in `.env`. `pnpm sandbox-check` tests this project's
assumptions about the API and sends one NGN 1,000 test payout.

## Demo agent

`pnpm demo` runs a Claude agent that restocks a made-up shop: one payment goes through, one waits for you, and a fake
invoice is refused. It needs `AGENT_WALLET_TOKEN` in `.env` and a Claude sign-in (`ant auth login`, or `ANTHROPIC_API_KEY`),
and each run is billed to that Claude account. [Recording the demo](docs/DEMO.md) has the steps.

## Website

`apps/site` has the landing page, docs, terms, privacy and contact pages. The header and footer are repeated in each page, so
change them in all five. The photos are from Unsplash, by
[Ben Iwara](https://unsplash.com/photos/a-man-driving-a-yellow-van-down-a-street-FHo82ziqAaQ),
[Nupo Deyon Daniel](https://unsplash.com/photos/aerial-view-of-city-buildings-during-daytime-67ruAEYmp4c) and
[Muhammad-Taha Ibrahim](https://unsplash.com/photos/woman-in-a-clothing-store-with-racks-of-clothes-zoWuHiPJYHc).

```
pnpm site                                  # http://localhost:4100
pnpm --filter @agent-wallet/site build     # writes apps/site/dist, which any static host can serve
```

The landing page uses GSAP for the entrance and scrolling, Motion for the messages and the payment demo, and React Three Fiber
for the 3D logo. The 3D code loads only when that section is near. With reduced motion turned on, the page stays still.

## Tests

`pnpm test` starts its own throwaway Postgres and sends nothing to Kora or Claude. If Postgres is not found, set `PG_BIN` to its
`bin` folder, or `TEST_DATABASE_URL` to an empty database.

## Read next

- [Architecture](docs/ARCHITECTURE.md): how it works and why
- [Recording the demo](docs/DEMO.md): setup and script
- [Sources](docs/SOURCES.md): the public page behind every Kora detail
