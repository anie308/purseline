# Sources

Every Kora detail in this repo and the public page it came from. Read on 2026-12-11.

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

## Not documented, so check in the sandbox

Run on 2026-12-15: a payout succeeded, a repeated reference was refused, and invalid accounts were refused up front.

- The test key prefix. Test mode requires `sk_test_` and refuses everything else.
- HTTP status codes for errors. We match Kora's documented messages, and treat anything unfamiliar as "unknown".
- The wording for an account that does not exist. The sandbox says "We couldn't find this bank account", which is not in
  the docs.
- A webhook event id. None is listed, so we recognise a replay by a digest of the body.
