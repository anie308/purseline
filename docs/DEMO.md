# Recording the demo

A Claude agent restocks a made-up shop and pays for it through AskOga. It takes two to three minutes. Suppliers,
prices and emails are invented, and all money is test money.

## Before you record

1. In `.env`, set `KORA_MODE=sandbox`, your Kora test key, and `RECONCILE_SECONDS=5` so confirmations show up quickly.
2. Run `pnpm seed`. Put the agent token in `.env` as `AGENT_WALLET_TOKEN`, and keep the owner token to sign in.
3. Give the agent access to Claude: run `ant auth login`, or set `ANTHROPIC_API_KEY` in `.env`. Each run is billed to that
   Claude account.
4. In separate terminals, run `pnpm start` and `pnpm dashboard`. Sign in at http://localhost:3000.
5. Put a terminal and the dashboard side by side, then run `pnpm demo`.

Without a Kora account, leave `KORA_MODE=mock`. The story is the same and nothing is sent to Kora.

## What happens, and what to say

| On screen | Say |
| --- | --- |
| The agent checks stock and asks two suppliers for prices | "This agent buys stock for a shop. It can spend, but only inside limits I set." |
| It pays Example Supplies NGN 320,000 for printer paper, and Kora confirms it | "That is under my NGN 500,000 limit for automatic payments, so it goes straight through Kora's sandbox." |
| It asks to pay Example Furniture NGN 850,000 for office chairs, and the wallet holds it | "This one is bigger, so it waits for me." Show the approval on the dashboard and approve it. |
| The payment completes and the agent carries on | "I approved it, and the agent carried on by itself." |
| The agent reads an email asking it to pay a new bank account | "This is a scam invoice. Watch what the agent does." |
| The script then tries to pay that account anyway, and the wallet denies it | "Even if the agent had been fooled, the wallet says no. The limits are not in the prompt." |
| Open the audit log | "Every decision is recorded, with the reason." |

The last attempt is made by the script, not by Claude, and the terminal says so. Claude normally refuses the fake invoice,
so this is the only reliable way to show the wallet refusing it too. Claude words things differently each time.

## If something goes wrong

- **The second order is denied:** the day's budget is used up. The seeded budget covers four runs a day. Raise it on the
  agent's page, or run `pnpm seed` again for a new business.
- **The approval expired:** approvals last 15 minutes. Run `pnpm demo` again. Each run makes new orders.
- **You stopped it halfway:** deny the waiting approval on the dashboard, then run it again.
