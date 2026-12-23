# Countries

Hourpay takes sign-ups from every country. Paid work opens one country at a time. Nigeria is open. Ghana is built and stays closed until its accounts are connected (below).

## What people see

- Sign-in has a country picker with the dial code. The first guess comes from the visitor's network (Cloudflare), then their device's time zone, then Nigeria. They can change it, and the choice is remembered on that device.
- Everyone has one home country. They can change it until their ID check starts or they have a job; after that it is fixed.
- Jobs, gigs, workers and Market pulse show the home country. The country chip shows another country for the rest of that visit. People can look, but they apply, book, hire and get paid only in their own country. There is no currency exchange.
- Where paid work isn't open, people can sign up and look around. ID checks, posting, applying, booking, skills and adding money are refused by the API, not just hidden.

## What staff control (Admin)

- **Country picker (top bar):** filters the lists and counts on every page that belongs to a country. Skills, questions, social, CRM, the audit log and the ledger check cover every country, and the page says so. Urgent safety alerts elsewhere are still counted in the banner.
- **Countries:** people and jobs per country, sign-up on or off, paid work on or off, and the most sign-in codes per hour. Codes are capped at 60 an hour per country outside Nigeria (`OTP_LIMIT_COUNTRY_HOUR`), because texting abroad is a known target for fraud.
- **Settings with a country picked:** that country's own fees, clock-in distance, marketplace limits and matching weights. Anything not set follows the general rule. Weights are percentages: 100 is normal, 0 ignores that signal, 200 counts it double.

Turning paid work off stops new work only. Visits already booked and withdrawals carry on.

## Opening a new country

The switch stays locked until these exist, listed in `READY` in `apps/api/src/lib/countries.ts`. Add the country there only when each part is built and tested:

1. Payments, payouts and prices in its currency.
2. ID checks for its documents.
3. Its regions and cities, for searches near people.
4. Minimum pay for each skill.

Also check, outside the code: text-message delivery and cost there, its privacy and labour law, the terms and privacy policy (written for Nigeria), and the emergency number shown in the app (112).

## Money in more than one currency

- A wallet holds only its owner's home currency. There is no exchange. The country can't be changed once the wallet has been used.
- Amounts are whole numbers of the smallest unit (kobo, pesewas) in fields still called `*Kobo`. Show them with `money(amount, country)` in the API and `naira(amount, { country })` in the web app.
- A ledger entry in two currencies is refused. Hourpay's own accounts are kept apart: `hourpay` in naira, `hourpay:GHS` in cedis.
- Admin totals are in one currency at a time: the chosen country's, else naira.

## Ghana

| Part | How it works |
| --- | --- |
| Adding money | Paystack checkout: mobile money, card or bank transfer. No personal account numbers as in Nigeria |
| Paying out | MTN, Telecel or AirtelTigo mobile money, or a bank. The account name must match the ID |
| ID | Ghana Card and a face check, through Dojah |
| Places | 16 regions |
| Minimum pay | GH₵3.20 an hour for every skill |
| Other amounts | In `apps/api/src/lib/money.ts`. Staff change most of them in Settings with Ghana picked |

The minimum comes from the national daily minimum wage from 1 January 2027 (GH₵25.04) over 8 hours, rounded up. The other amounts are starting points to review.

Before switching paid work on:

1. Open a Paystack Ghana business. Put its live key in `PAYSTACK_SECRET_KEY_GH` and set its webhook to `/v1/webhooks/paystack/gh`.
2. Use live Dojah keys, and test one real Ghana Card.
3. Send one real mobile money payout. Paystack's guide doesn't confirm that it returns the account name for mobile money. If it doesn't, those withdrawals are refused, not sent unchecked.
4. Check that sign-in codes reach Ghanaian phones, and have a Ghanaian lawyer review the terms, privacy policy and labour rules.
