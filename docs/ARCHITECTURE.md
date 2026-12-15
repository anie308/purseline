# Architecture

The design assumes the agent can be fooled, so every limit is enforced outside it.

| Part | What it does |
| --- | --- |
| `packages/policy-engine` | Pure function: allow, hold or deny, with reasons |
| `packages/kora-client` | Typed client for Kora's public API, plus an in-memory mock |
| `apps/api` | Payments, approvals, ledger, audit log, HTTP API (NestJS) |
| `apps/mcp-server` | Eight MCP tools over stdio. Calls the API with the agent's token and never sees a Kora key |
| `apps/demo-agent` | Claude buying stock for a made-up shop. Spends only through the MCP server |
| `apps/dashboard` | Owner pages (Next.js): approvals, agents, limits, payees, payments, ledger, audit log |

## Rules

- **Cap and threshold are different.** Above the threshold, a payment waits for the owner. Above the cap, it is
  denied, and an approval cannot change that.
- **Only the owner adds payees.** Anything else is denied. An agent can suggest one, which sits in its own table until the
  owner accepts it. Each account can be suggested once, and an agent can have five waiting, so it cannot nag.
- **Approval is re-checked.** It waives the threshold and the hourly limit; every other rule runs again.
- **Budgets reset at midnight in Lagos.** Money counts from the moment it is reserved. Kora's fees are not counted.
- **Held payments reserve nothing** until they are approved. Every request, even a denied one, uses an hourly slot.

## Payment states

```
held ──> approved ──> processing ──> succeeded
  │          └────────────┴───────> failed ──> succeeded (Kora reports success late)
  └──> denied or cancelled
```

A request starts as `held`, `approved` or `denied`.

Only the agent that asked can cancel, and only while the payment is held. Cancelling takes the same locks as approving, so
one of them wins and the other is told.

## Test and live

Kora uses one address for both modes, so only the key decides whether money is real. These checks keep them apart:

- **The mode comes from the key.** Each mode has its own setting for it and refuses the other's prefix.
- **Live needs a live command.** `KORA_MODE=live` with `pnpm start` stops with an error, and so does `pnpm start:live`
  without it.
- **A database is marked once**, as test or live, and refuses to open in the other mode. Nobody can carry test payees,
  limits or tokens into live.
- **Tokens name their mode**, and using one in the wrong place says so.
- **The agent is told.** The MCP server's name, its instructions, `pay_supplier` and every payment result say test or live.
- **The owner is told** on every dashboard page and approval link. If the dashboard cannot tell, it says to assume live.
- **Printed approval links, the demo agent and `pnpm seed` refuse live mode.**

## Why money cannot go wrong

- **Overspending:** each request locks its agent's row, so one agent's requests run one at a time.
- **Paying twice:** `processing` is committed before Kora is called, and only an `approved` payment can be sent.
  Each payment has one reference, stored first, which Kora also requires to be unique.
- **Timeouts:** Kora says not to treat these as failures. The budget stays reserved until a webhook or a status check
  settles it, or Kora has had no record of the payout for 30 minutes.
- **Disagreement:** if Kora's amount differs, or a failure follows a success, nothing changes and the audit log
  records `payment.conflict`.
- **Records:** database triggers make the ledger, audit log and policies append-only and force ledger postings to
  balance. The audit log is hash-chained.

Lock order is agent, then payment, then audit log. Breaking it can deadlock.

## HTTP API

| Caller | Proof | Routes |
| --- | --- | --- |
| Agent | `awt_` token | `/agent/limits`, `/agent/balance`, `/agent/verify-payee`, `/agent/payee-requests`, `/agent/payments` |
| Owner | `awo_` token | `/agents`, `/payees`, `/payee-requests`, `/intents`, `/ledger`, `/audit`, `/approvals` |
| Approval link | One-time token | `/a/:token`: GET shows the payment, POST decides |
| Kora | Webhook signature | `/webhooks/kora` |

- **Amounts are strings in main units**, like "320000.00". Asking a language model for kobo invites mistakes of 100 times.
- **GET never approves.** Chat apps open links to preview them.
- **`processing` is its own outcome**, because only Kora's webhook or a status check can confirm a payment.
- **`get_spending_limits` also lists payees.** Otherwise an agent could not learn a `payee_id`.

## Dashboard

- **It has no powers of its own.** It calls the owner routes above, so the API checks and audits every change.
- **Browser scripts cannot read the owner token.** It stays in an httpOnly, same-site cookie for 12 hours, and only the
  dashboard's server sends it to the API.
- **Other sites cannot frame it**, so they cannot trick the owner into pressing Approve.
- **A decided approval stays where it was.** If it vanished, the next Approve button would move under the pointer.

## Background work

The API runs one timer (every 30 seconds by default) that expires old approvals, sends approved payments a crash left
behind, and asks Kora about unfinished ones. Postgres already holds that state, so there is no separate queue.

## Known limits

- Live mode has only been tested against the mock. No real payout has been made with it.
- Owners are not messaged when something is waiting. They have to look at the dashboard, and an approval expires after 15
  minutes.
- The owner signs in with one long-lived token. There are no passwords, separate users or way to replace a lost token.
- Serve the dashboard over HTTPS anywhere but your own machine. The proxy must set `x-forwarded-proto`.
- Someone with full database access could delete the newest audit events, or rebuild the whole chain. Detecting that
  means publishing the latest hash somewhere else.
- Approval links use a random 256-bit token, stored hashed, instead of a signature. It is single-use and expires.
