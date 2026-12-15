# Purseline: an agent wallet for African fintech

A purse for your agent, and a line it cannot cross. The code still uses the working
name `agent-wallet` for packages and settings, and the repository still has its old name, `askoga`.

Let AI agents spend money through African fintech, inside limits a human sets and can audit.

> Purseline is an independent project, not affiliated with or endorsed by any fintech. Built on public API docs. It starts in
> test mode, where no real money moves. [Live mode](#live-mode) is separate and has not been tried with real money.

## Status

Built: the policy engine, payments, approvals, ledger, audit log, webhooks and reconciliation, the HTTP API, the MCP
server with eight tools, the owner dashboard, a demo agent, and four fintechs you can connect. Three of them work in test mode
only, and have been tested against pretend versions, not their real test modes yet.

Not built yet: WhatsApp messages.

## Run it

You need [Git](https://git-scm.com/downloads), [Node.js](https://nodejs.org) 22 or newer, pnpm (`npm install -g pnpm`) and
[Docker Desktop](https://www.docker.com/products/docker-desktop/), open and running. You don't need a fintech account.

1. Get the code. Run everything after this from the `askoga` folder.

   ```
   git clone https://github.com/anie308/askoga.git
   cd askoga
   ```

2. Install it and create your settings file. The defaults work as they are.

   ```
   pnpm install
   cp .env.example .env
   ```

3. Start the database. If you already have Postgres, put an empty database's address in `.env` as `DATABASE_URL` instead.

   ```
   docker compose -f infra/docker-compose.yml up -d
   ```

4. Create a made-up business. This prints an owner token and an agent token once, so save them.

   ```
   pnpm seed
   ```

5. Start the API, and leave it running.

   ```
   pnpm start
   ```

6. In a second terminal, start the dashboard. Open http://localhost:3000 and sign in with the owner token.

   ```
   pnpm dashboard
   ```

Then connect an agent. For any MCP client that starts local servers:

```json
{
  "mcpServers": {
    "agent-wallet": {
      "command": "pnpm",
      "args": ["--silent", "--dir", "/path/to/askoga/apps/mcp-server", "start"],
      "env": { "AGENT_WALLET_TOKEN": "awt_..." }
    }
  }
}
```

## Connect a fintech

Put your test keys in `.env`. Use as many as you like, and set the others to `off`. The first one that is on is the default.

| Settings | Check it, with one NGN 1,000 test payout |
| --- | --- |
| `KORA_MODE=sandbox`, `KORA_SECRET_KEY` | `pnpm sandbox-check kora` |
| `PAYSTACK_MODE=sandbox`, `PAYSTACK_SECRET_KEY` | `pnpm sandbox-check paystack` |
| `FLUTTERWAVE_MODE=sandbox`, `FLUTTERWAVE_SECRET_KEY` | `pnpm sandbox-check flutterwave` |
| `NOMBA_MODE=sandbox`, `NOMBA_ACCOUNT_ID`, `NOMBA_CLIENT_ID`, `NOMBA_CLIENT_SECRET` | `pnpm sandbox-check nomba` |

Each payee is paid through the one you choose on the Payees page. All of them share the agent's one budget. Purseline never
switches by itself, because trying a second one after the first goes quiet could pay someone twice.

- **With `PAYSTACK_MODE`,** turn off transfer confirmation in its dashboard, or every payment waits for a one-time code. To hear
  about money that comes back after it was paid, set its webhook to `/webhooks/paystack` on your server.
- **With `FLUTTERWAVE_MODE`,** allow transfers by API and your server's IP address in its dashboard first. It takes whole naira
  only, and a test payment takes about a minute to finish.
- **With `NOMBA_MODE`,** use the sandbox keys from its dashboard, not the live ones made with them. It allows 5 transfers a minute
  to the same account. To hear about money that comes back later, set its webhook to `/webhooks/nomba` and fill in `NOMBA_WEBHOOK_KEY`.

## Live mode

Live mode moves **real money**. It is tested against a pretend fintech only, so nobody has proved it with a real payout yet. Try
everything in the sandbox first, then start with very small limits and one payee you know. Live mode works with `KORA_MODE` only for now.

| | Test | Live |
| --- | --- | --- |
| Settings file | `.env` | `.env.live` |
| Secret key | `KORA_SECRET_KEY`, `sk_test_` only | `KORA_LIVE_SECRET_KEY`, `sk_live_` only |
| Database | Its own | Its own. One used for test is refused, and the other way round |
| Tokens | `awo_test_`, `awt_test_` | `awo_live_`, `awt_live_` |
| API and dashboard | Ports 4000 and 3000 | Ports 4001 and 3001 |
| Start it | `pnpm start`, `pnpm dashboard` | `pnpm start:live`, `pnpm dashboard:live` |

1. Meet your fintech's [requirements for live mode](https://developers.korapay.com/docs/test-live-modes) and get your live key.
2. Create an empty database, copy `.env.live.example` to `.env.live`, and fill in both.
3. Create your business. This prints a live owner token once.

   ```
   pnpm owner:live "Your Business" you@example.com
   ```

4. Run `pnpm start:live`, and `pnpm dashboard:live` in a second terminal. Open http://localhost:3001. Every page has a red
   bar that says Live.
5. Create an agent, set small limits and add one payee. Nothing copies over from test.
6. Give the agent its `awt_live_` token and `"AGENT_WALLET_URL": "http://localhost:4001"`. Name that MCP server
   `purseline-live`, so you can see which one the agent is using.

Both run on your own machine and only answer to it. Before putting either on a server, read the
[known limits](docs/ARCHITECTURE.md#known-limits). It can also
[limit payouts to your server's IP address](https://developers.korapay.com/docs/how-do-i-whitelist-payout-ip-addresses-on-the-merchant-dashboard).

## Demo agent

`pnpm demo` runs a Claude agent that restocks a made-up shop: one payment goes through, one waits for you, and a fake
invoice is refused. It only runs in test mode. It needs `AGENT_WALLET_TOKEN` in `.env` and a Claude sign-in (`ant auth login`, or `ANTHROPIC_API_KEY`),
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

`pnpm test` starts its own throwaway Postgres and sends nothing to a fintech or Claude. If Postgres is not found, set `PG_BIN` to its
`bin` folder, or `TEST_DATABASE_URL` to an empty database.

## Contributing

Help is welcome. Please read [the note for contributors](CONTRIBUTING.md) first.

## Read next

- [Architecture](docs/ARCHITECTURE.md): how it works and why
- [Recording the demo](docs/DEMO.md): setup and script
- [Sources](docs/SOURCES.md): the public page behind every API detail
