# 18 · Payments: wallet first, Paystack and Flutterwave

How money gets into and out of Hourpay. Everything inside the app (job escrow, fees, courses, assessments, commission) is paid **from the wallet**. Paystack and Flutterwave are only used at the edges: **adding money** and **withdrawing to a bank**.

## 1. Paying for something: wallet first

1. The pay sheet shows the price and **your wallet balance**.
2. **Enough in the wallet:** tap Pay. It's paid at once, with **no face check**, even on a new phone or above the shield. A face check only comes up if a risk signal is raised (see [13 · Liveness](13-liveness-and-identity-assurance.md)).
3. **Not enough:** the sheet says how much is missing ("Your wallet is ₦15,000 short") and offers to **add exactly that**. You pay it by bank transfer, USSD or card on the provider's page. When you come back, the same thing continues:

| What you were paying for | After adding money |
|---|---|
| A skills assessment (Grow → Get vetted) | The pay sheet opens again with the balance now enough |
| A course (Grow → Learn a skill) | The enrol sheet opens again |
| Funding a job, or a cash job's 10% service fee | The job is funded and goes live automatically (`/hire?fund=<id>`) |
| Accepting an offer at a higher rate (`needs_topup`) | Back to My jobs; tap Accept again |
| Commission owed from cash or transfer jobs | Paid off automatically as soon as the money lands |

The API backs this up: any payment the wallet can't cover returns `409 insufficient_funds {shortByKobo}`, and nothing is charged.

## 2. Adding money (deposits)

```
POST /v1/wallet/deposits {amountKobo, provider?, returnTo?}  →  {reference, checkoutUrl}
   the app goes to checkoutUrl (Paystack or Flutterwave page: bank transfer, USSD, card)
   the provider sends the user back to  APP_URL/wallet/added?reference=…   (Flutterwave: ?tx_ref=…)
POST /v1/wallet/deposits/:reference/verify   →  {status: pending | success | failed, creditedKobo, returnTo}
POST /v1/webhooks/paystack | /v1/webhooks/flutterwave        (provider → us)
```

- **It's only credited after the provider confirms it.** We call Paystack `GET /transaction/verify/:ref` or Flutterwave `GET /transactions/verify_by_reference`. The amount credited is what the **provider** confirms, never what the browser says. Only NGN is accepted.
- **It's credited once**, whichever comes first: the return page, the webhook or the sweep. The status change and the ledger entry happen in one transaction with the idempotency key `deposit:<reference>`.
- **Webhooks are checked.** Paystack's must carry `x-paystack-signature`, an HMAC-SHA512 of the raw body with the secret key. Flutterwave's must carry `verif-hash`, equal to `FLUTTERWAVE_WEBHOOK_HASH`. Anything else gets 401. Even a valid webhook is re-checked with the provider's API before money moves.
- **Missed webhooks.** A sweep (every minute, `reconcilePayments`) asks the provider about deposits still pending after 2 minutes. After 2 days, an unfinished checkout is marked failed.
- **Slow transfers.** A bank transfer can take a minute or two. The return page keeps checking for about 2 minutes and tells the user they can leave: the money lands as soon as it's confirmed.
- **What the user's bank sees.** Providers require an email address, but users only have phones, so we send `u<id>@customers.hourpay.live`. We never send their phone number as the email.
- **Owed commission comes first.** Money added pays off any commission owed from cash or transfer jobs before anything else (same as before).
- **Fees.** Provider charges, such as Paystack's 1.5% (capped), are absorbed by Hourpay. The user gets the full amount they paid. Revisit this in the business model if volumes grow.

Ledger: `psp_clearing −amount`, `user:available +amount` (kind `funding`, memo "Bank transfer via Paystack").

## 3. Withdrawing to a bank

```
GET  /v1/wallet/banks                                   provider's bank list (cached 6 h)
POST /v1/wallet/resolve-account {bankCode, accountNo}   → {accountName, matchesYou}
POST /v1/wallet/withdrawals {amountKobo, bankCode, accountNo}   (Idempotency-Key)
GET  /v1/wallet/withdrawals
```

1. The user picks their bank from the list and types the 10-digit account number. The app looks the account up with the provider and shows the **real account name** ("✓ Bola Ogun").
2. **It must be the user's own account.** The name the provider returns must match the verified NIN name. Withdrawals to anyone else are refused. The user can't type the name, so it can't be faked.
3. **A face check happens here** (money leaving Hourpay): for the first withdrawal, anything at or above the shield, or from a phone first seen in the last 72 hours.
4. The money leaves the wallet at once (`payout_in_transit`) and goes out as a provider transfer:
   - Paystack: `POST /transferrecipient`, then `POST /transfer`
   - Flutterwave: `POST /transfers`
   - Reference: `hpwd-<32 hex>`
5. **Settled or returned.** The provider's webhook (`transfer.success` / `transfer.failed` / `transfer.reversed`; Flutterwave `transfer.completed`) settles it, or **puts the money back in the wallet** if the bank rejects it. The sweep checks the status of transfers it hasn't heard about. If the provider refuses outright (for example, our balance at the provider is too low), the money is returned at once and the user is told.
6. The account is saved (`payout_accounts`) to fill in next time. Admin → Payouts can still settle or fail a stuck payout by hand.

`PAYOUT_PROVIDER` picks which provider sends withdrawals. If both are set up, users can add money with either.

## 4. Setting it up

In `apps/api/.env` (see `.env.example`):

```
PAYSTACK_SECRET_KEY=sk_test_…          PAYSTACK_PUBLIC_KEY=pk_test_…
FLUTTERWAVE_SECRET_KEY=FLWSECK_TEST-…  FLUTTERWAVE_PUBLIC_KEY=FLWPUBK_TEST-…
FLUTTERWAVE_WEBHOOK_HASH=<a long random string, also typed into the Flutterwave dashboard>
PAYOUT_PROVIDER=paystack
APP_URL=http://localhost:5173
```

| | Paystack | Flutterwave |
|---|---|---|
| Test vs live | Test keys use Paystack's test mode | Test keys use Flutterwave's sandbox |
| Webhook URL to register | `https://<api>/v1/webhooks/paystack` | `https://<api>/v1/webhooks/flutterwave`, plus the secret hash |
| Test payments | Test cards and "bank transfer" in the test checkout | Test cards and bank transfer in the sandbox checkout |
| Withdrawals | Transfers need a funded test balance. Turn off "OTP for transfers" in Settings → Preferences, or they stay pending. | Sandbox transfers can be completed from the dashboard |

**Local development:**
- Ghana has its own Paystack business: key `PAYSTACK_SECRET_KEY_GH`, webhook `/v1/webhooks/paystack/gh`. See [Countries](23-countries.md).
- Webhooks can't reach `localhost`. That's fine: the return page and the sweep verify payments directly.
- To test webhooks, expose the API with a tunnel (e.g. `cloudflared` or `ngrok`) and register that URL.
- **With no keys at all**, dev uses a local **sandbox**: "Add money" succeeds at once, and withdrawals settle at once using the user's own name. Production refuses to start payments without real keys.

## 5. Code and tests

- `apps/api/src/modules/payments/providers.ts`: the Paystack, Flutterwave and sandbox providers (one interface: deposit, verify, banks, resolve, transfer, webhook).
- `apps/api/src/modules/payments/routes.ts`: deposits, verifying, webhooks, banks, account lookup and the reconcile sweep.
- `apps/api/src/modules/wallet.ts`: withdrawals.
- `apps/api/src/migrations/020_payments.sql`: `deposits`, `payout_accounts`, and the withdrawals' provider, reference, bank code and provider ref.
- `apps/web/src/PayIn.tsx`: `AddMoney`, `WalletCheck` and the `/wallet/added` return page. They're used in Wallet, Grow (assessments and courses) and Hire (funding, service fee, offer top-ups).
- `apps/api/test/payments.test.ts`:
  - Sandbox deposit, credited once.
  - Wallet-first payment with no face check, and the exact shortfall.
  - Paystack: signed webhook, replay, sweep, name-matched withdrawal, failed transfer returned, refused transfer returned.
  - Flutterwave: secret hash, credited only after verification.
  - Both providers configured.
  - Providers are stubbed, so tests never call the internet.
