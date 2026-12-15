# Contributing to Purseline

Hi, I'm Aniebietabasi. I built Purseline so an AI agent can make payments without holding the owner's secret key. Thank you for
taking a look. Fixes, tests, docs and questions are all welcome, and you don't need to be a payments person to help.

If it's your first time here, run it with the [README](README.md), then read [how it works](docs/ARCHITECTURE.md). If a step
in the setup confused you, please tell me. That is useful too.

## Where help is needed

- **Another African fintech.** Each one is a small package like [packages/paystack-client](packages/paystack-client). Please open an
  issue first.
- **Approvals on WhatsApp.** Owners can only approve from the dashboard or a link for now.
- **Trying it with your own agent.** Connect it, try to get past the limits, and tell me what happened.
- **Setup on Mac and Linux.** I built this on Windows.

## Before you write code

For a small fix, go ahead and open a pull request. For anything bigger, please open an issue first so we can agree on it before
you spend your time.

## Rules I can't bend

1. **Public information only.** Every detail about a fintech's API needs a link to a public page in [docs/SOURCES.md](docs/SOURCES.md).
   If you work at one or used to, please don't add anything you only know from there.
2. **Test and live stay apart.** Test mode is the default, and nothing should make it easier to reach live mode by mistake. Please
   use the mock or a test key while you work, never a live one.
3. **No secrets or real people.** No keys, tokens, real customers or real account numbers, including in tests and screenshots.
4. **The agent never gets around the policy engine.** Every payment goes through it, and an agent never sees a secret key.
5. **Money is whole kobo.** Use `bigint`, never decimals.

## Sending a change

1. Fork the repo and clone your fork.
2. Create a branch: `git checkout -b fix-what-you-are-fixing`
3. Make the change. If it touches limits, payments or approvals, add a test.
4. Run `pnpm test` and `pnpm typecheck`. The tests need Postgres on your machine, and the README says how to point to it.
5. Open a pull request that says what changed and how you checked it.

By sending a change, you agree that it can be shared under the [MIT licence](LICENSE).

## Found a security problem?

Please don't open a public issue. Email me at aobo443@gmail.com and give me time to fix it first.

Thanks,
Aniebietabasi
