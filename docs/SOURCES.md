# Sources

Every detail about a provider's API in this repo, and the public page it came from.

## Kora

Read on 2026-12-11.

API reference: https://docs.korapay.com. Guides: https://developers.korapay.com/docs.

| Detail | Public source |
| --- | --- |
| Base URL; bearer secret key | [API reference, Introduction](https://docs.korapay.com) |
| `POST /transactions/disburse`, its fields and response | [Payout via API](https://developers.korapay.com/docs/payout-via-api) |
| Amounts are major units with two decimals | [Payout via API](https://developers.korapay.com/docs/payout-via-api) |
| Do not treat 5xx or unexpected errors as a failed payout | [Payout via API](https://developers.korapay.com/docs/payout-via-api) |
| `GET /transactions/:reference`; status is processing, success or failed | API reference, Verify Payout Transaction |
| `POST /misc/banks/resolve` | [Payout utilities](https://developers.korapay.com/docs/payout-utilities) and API reference, Bank Account Resolve |
| `GET /balances` | [Balance API](https://developers.korapay.com/docs/balance-api) |
| Errors that happen before a payout starts; "Transaction not found"; duplicate reference | [Errors](https://developers.korapay.com/docs/errors) |
| `x-korapay-signature`: HMAC-SHA256 of the `data` object only | [Webhooks](https://developers.korapay.com/docs/webhooks) |
| `transfer.success`, `transfer.failed`, and their fields | [Webhooks](https://developers.korapay.com/docs/webhooks) |
| Test and live keys are different; live keys work after Kora approves the account | [API keys](https://developers.korapay.com/docs/api-keys) and [Test & Live Modes](https://developers.korapay.com/docs/test-live-modes) |
| Live secret keys start with `sk_live_` | The code sample in [Webhooks](https://developers.korapay.com/docs/webhooks) |
| Payouts can be limited to an IP address | [Whitelisting payout IPs](https://developers.korapay.com/docs/how-do-i-whitelist-payout-ip-addresses-on-the-merchant-dashboard) |
| Test bank accounts (033, 035, 011) | [Testing your integration](https://developers.korapay.com/docs/testing-your-integration) |

### Not documented, so check in the sandbox

Run on 2026-12-15: a payout succeeded, a repeated reference was refused, and invalid accounts were refused up front.

- The test key prefix. Test mode requires `sk_test_` and refuses everything else.
- HTTP status codes for errors. We match Kora's documented messages, and treat anything unfamiliar as "unknown".
- The wording for an account that does not exist. The sandbox says "We couldn't find this bank account", which is not in
  the docs.
- A webhook event id. None is listed, so we recognise a replay by a digest of the body.

## Paystack

Read on 2026-12-15. Test mode only. "Spec" is [Paystack's OpenAPI file](https://github.com/PaystackOSS/openapi/blob/main/dist/paystack.yaml).

| Detail | Public source |
| --- | --- |
| Base URL; bearer secret key; `POST /transfer` and its fields | [Transfers API](https://docs-v2.paystack.com/docs/api/transfer/) |
| Amounts are whole kobo | [Transfers API](https://docs-v2.paystack.com/docs/api/transfer/) |
| Reference: lower case letters, numbers, `-` and `_`, at least 16 | Spec, `TransferBase`, and [Single transfers](https://docs-v2.paystack.com/docs/transfers/single-transfers/) |
| `POST /transferrecipient`; the same account returns the same recipient | Spec, Create Transfer Recipient |
| `GET /transfer/verify/:reference`; the list of statuses | Spec, Verify Transfer and List Transfers |
| `GET /bank/resolve` | Spec, Resolve Account Number |
| `GET /balance` | Spec, Fetch Balance |
| Refusals; "Transfer not found"; a reference that was already used | [Transfer errors](https://docs-v2.paystack.com/api/errors/transfer) |
| A one-time code is needed unless confirmation is turned off | [Single transfers](https://docs-v2.paystack.com/docs/transfers/single-transfers/) |
| `x-paystack-signature`: HMAC-SHA512 of the body | [Webhooks](https://docs-v2.paystack.com/docs/payments/webhooks/) |
| `transfer.success`, `transfer.failed`, `transfer.reversed` | [Webhooks](https://docs-v2.paystack.com/docs/payments/webhooks/) |
| Test transfers always succeed | [Single transfers](https://docs-v2.paystack.com/docs/transfers/single-transfers/) |
| Test account 057, 1000000001 | [Make your first transfer](https://paystack.com/docs/v2/disbursements/get-started), seen in a search summary only |

### Not documented, so check with a test key

Nothing here has been run against Paystack yet. Run `pnpm sandbox-check paystack`.

- The test key prefix. We require `sk_test_` and refuse everything else.
- Which statuses are final. We treat only success, failed and reversed as final. The budget stays reserved for any other.
- The fields in failed and reversed webhooks. Only the success one has a sample, so we expect the same shape.
- HTTP status codes for errors. We match the documented messages, and treat anything unfamiliar as "unknown".
- Newer docs mention a `Paystack-Signature` header that will replace `x-paystack-signature`. We do not support it yet.

## Flutterwave

Read on 2026-12-15. Version 3, test mode only. "Spec" is [Flutterwave's v3 OpenAPI file](https://developer.flutterwave.com/api/v3/openapi.json).
We use v3 because it documents looking a transfer up by our own reference.

| Detail | Public source |
| --- | --- |
| Base URL; bearer secret key; test keys contain `_TEST` | [Authentication](https://developer.flutterwave.com/docs/authentication) |
| Secret test keys start with `FLWSECK_TEST-` | [Flutterwave's PHP library](https://github.com/Flutterwave/PHP) |
| `POST /transfers` and its fields; the amount is a 32-bit integer | [Create a transfer](https://developer.flutterwave.com/api/transfers/create-a-transfer) |
| Amounts are in naira; `NEW`, `PENDING`, `SUCCESSFUL` and `FAILED` | [Payouts](https://developer.flutterwave.com/docs/payout-outflow/introduction) |
| `GET /transfers?reference=` | Spec, Get all transfers |
| After a 503, look the reference up, and send again only if there is no record | [Payouts](https://developer.flutterwave.com/docs/payout-outflow/introduction), Handling Errors |
| "amount is required"; a 400 can also mean the server's IP address is not allowed | [Payouts](https://developer.flutterwave.com/docs/payout-outflow/introduction), Handling Errors |
| Requests time out after about 28 seconds | [Timeouts](https://developer.flutterwave.com/docs/error-timeouts) |
| `POST /accounts/resolve` | Spec, and [Retrieve bank account name](https://developer.flutterwave.com/api/misc/resolve-account-transfer-details) |
| `GET /balances/:currency` | [Balance by currency](https://developer.flutterwave.com/api/misc/get-balances-per-currency) |
| `transfer.completed` for both success and failure | [Payouts](https://developer.flutterwave.com/docs/payout-outflow/introduction) |
| `verif-hash` carries the secret hash itself; look a payment up before acting on a webhook | [Webhooks](https://developer.flutterwave.com/docs/webhooks) |
| Test accounts 044, 0690000031 to 0690000041; test transfers stay pending unless the reference ends in `_PMCK`; `DU_1` makes it one minute | [Testing](https://developer.flutterwave.com/docs/testing) |

### Not documented, so check with a test key

Nothing here has been run against Flutterwave yet. Run `pnpm sandbox-check flutterwave`.

- What `GET /transfers?reference=` returns when nothing matches. The docs say an "empty object". We accept an empty list as "no
  record", and treat anything else as "unknown".
- Whether the API really refuses kobo. The field is an integer, so we refuse them first.
- The wording for a used reference, too little money or a bad account. Except for a missing field, we treat every refusal as
  "unknown" and look the payment up.
- Any limit on the length of a reference.
- Money coming back after a successful transfer. No event or status for it is documented.
- When v3 will stop working. We found no date. Version 4 exists, with a different way to sign in.

## Nomba

Read on 2026-12-15. Sandbox only.

| Detail | Public source |
| --- | --- |
| Sandbox base URL; live keys fail there; both pairs of keys are made together | [Environment](https://developer.nomba.com/docs/api-basics/environment) |
| `POST /v1/auth/token/issue`, the `accountId` header, 30-minute tokens | [Authenticate](https://developer.nomba.com/docs/getting-started/authentication) |
| One session at a time; a 401 means get a new token | [Authentication best practices](https://developer.nomba.com/docs/guides/authentication-best-practises) |
| `POST /v2/transfers/bank` and its fields; amounts in naira; `merchantTxRef` must be unique | [Transfer to banks](https://developer.nomba.com/docs/products/transfers/transfer-to-banks) |
| 5 transfers a minute to the same recipient; a 201 is still pending | [Transfer to banks](https://developer.nomba.com/docs/products/transfers/transfer-to-banks) |
| `GET /v1/transactions/accounts/single?merchantTxRef=`; the 404 "Record not found" | [Fetch a single transaction](https://developer.nomba.com/nomba-api-reference/requery/fetch-a-single-transaction-on-the-parent-account) |
| What each status means; only `SUCCESS` and `REFUND` are final; the case can vary | [Response codes](https://developer.nomba.com/docs/api-basics/response-codes) |
| `INSUFFICIENT_BALANCE` creates no transaction; the used-reference error; test accounts 0000000201, 0000000202, 0000000451 | [Bank transfer testing](https://developer.nomba.com/docs/api-basics/testing/bank-transfer) |
| `POST /v1/transfers/bank/lookup` | [Bank account lookup](https://developer.nomba.com/nomba-api-reference/transfers/perform-bank-account-lookup) |
| `GET /v1/accounts/balance` | [Parent account balance](https://developer.nomba.com/nomba-api-reference/accounts/fetch-parent-account-balance) |
| Webhook events, headers, the signed fields and a worked example; do not act on `payout_failed` | [Webhooks](https://developer.nomba.com/docs/api-basics/webhook) |

### Not documented, so check with a test key

Nothing here has been run against Nomba yet. Run `pnpm sandbox-check nomba`.

- Whether the sandbox can find a transfer by `merchantTxRef`, and returns it. Without it we treat the answer as "unknown", and
  the payment stays unfinished.
- Whether the sandbox gives the documented 404 when nothing matches. Anything else is "unknown".
- The error for a bad account number. We accept a 400 or 404 that mentions the account or bank.
- The sandbox does not refuse a used reference. Nomba says production does, so this cannot be proved in the sandbox.

## Logos on the website

The files in `apps/site/img/fintech/` belong to the companies they name. They only show which fintechs Purseline can or cannot connect to. No company made, sponsored or endorsed Purseline. If an owner asks, the logo comes down.

| Logo | Where it came from |
| --- | --- |
| Kora | https://www.korahq.com/ |
| Paystack | https://github.com/PaystackHQ/nigerialogos |
| Flutterwave | https://flutterwave.com/ng/press-kit |
| Nomba | https://nomba.com/ |
| Squad | https://squadco.com/ |
| MTN MoMo | https://momodeveloper.mtn.com/ |
| pawaPay | https://www.pawapay.io/ |
| OPay | https://www.opayweb.com/ |
| Interswitch | https://interswitchgroup.com/ |
| Hubtel | https://hubtel.com/ |
| Paga | https://www.mypaga.com/ |
| Stitch | https://stitch.money/ |
| Onafriq | https://onafriq.com/ |

Monnify, M-Pesa, Fincra, Cellulant, Anchor and Yellow Card are written as plain text, because we did not find a logo file we could fetch.
