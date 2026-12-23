# 16 · Admin console: its own area, and every admin flow

The admin console is a **separate area at `/admin`**. It has its own layout (dark top bar and sidebar on desktop, a slide-in menu on phones) and never uses the worker/hirer bottom bar. Staff open it from **My Profile → Admin console**, or go straight to `/admin`; **Open app** goes back. Anyone who isn't staff sees "Admins only".

The sidebar groups the pages and shows live counts, refreshed every 30 seconds. A count turns red when something urgent is waiting (an SOS, safety words on WhatsApp, a disputed payment). On phones a red dot on the menu button shows the same thing.

| Group | Page | What staff do there |
|---|---|---|
| | **Overview** | "Needs attention" queue (safety, disputes, tickets, business reviews, stuck payouts, assessments), headline numbers, revenue |
| People | **Users** | Search by name, phone or profile link; filter active or suspended. Each user has a full page: wallet, skills, shifts worked, jobs posted, safety events, WhatsApp tickets, payouts, businesses, **ratings and reviews** (given and received) and history. **Suspend or reinstate**, **give or remove staff access**, **hide or restore a review** |
| | **Businesses** | CAC review queue: approve, reject, suspend. The owner's name links to their user page |
| Marketplace | **Jobs** | Every job with hirer, filled count, offers and escrow. **Take down** a draft or live job: unused escrow is refunded and waiting offers expire |
| | **Custom requests** | Skills hirers asked for that aren't listed, grouped by wording with demand and rates. **Move jobs** to a listed skill or **Add as new skill** (doc 15 §4) |
| | **Disputes** | Disputed shifts with both sides, the reason, clock times and the amount at stake. **Pay in full**, **pay part** (choose the minutes) or **refund the hirer** |
| Trust & safety | **Safety alerts** | SOS, safety words, wrong person at the door, Door Handshake timeouts, people who left a job early. Call buttons, map link, the job and the other party. **I'm handling this**, then **Resolve** with a note |
| | **Support inbox** | WhatsApp tickets (number below): reply within the 24-hour window, close, **reopen**, open the user's page |
| | **Vetting** | Assessments, everyone vetted, grant or remove badges (doc 15) |
| Skills & learning | **Skills**, **Test questions** | As in doc 15 |
| | **Training** | Every course with its business and owner, learners, completions, refunds and **fees held**; totals for courses live, learners, fees held and commission earned. Filters: All, **Needs attention**, Live, Paused. Open a course to see each learner, when the course should end, and any problem they reported. **Refund learner** or **Pay provider** for an enrolment; **Pause** or **Resume** a course (see below) |
| Money | **Payouts & ledger** | Money held (wallets, escrow, in transit), revenue, **ledger health check**, latest movements. For a payout the bank hasn't confirmed: **Settled** or **Failed** (failed returns the money to the wallet) |
| System | **Audit log** | Every staff and sensitive action, searchable, read-only |
| | **Settings** | Support WhatsApp number and whether the inbox is connected, fees, safety and vetting settings, the staff list |

## Rules built into every action

- **A written reason (at least 10 characters) is required** for suspensions, reinstatements, role changes, job takedowns, dispute decisions, safety resolutions, payout decisions and hiding or restoring reviews. It is stored in `audit_log` with the admin's name.
- **People affected get an SMS** when their account is suspended or reinstated, a job is taken down, a dispute is decided, or a payout fails. Each message includes the support WhatsApp number.
- **A suspension works at once.** Every API request now checks the account's status and role, so the user is blocked on their next tap. All their sessions are signed out, and their jobs leave the feed and Nearby workers. The login screen tells them the account is suspended and links to WhatsApp support so they can appeal.
- **Role changes also work at once**, without the person logging in again. Only ID-verified accounts can be made staff. Admins can't suspend themselves or change their own role. Founding admins (the `ADMIN_PHONES` setting) can't be suspended or demoted from the console.
- **Money follows the ledger.**
  - A part-payment releases only the decided minutes. The rest returns to the hirer when the booking ends.
  - A refund marks the shift `voided`.
  - Takedown refunds go through `escrow_refund`. Failed payouts go through `payout_reversed`.
  - Each of these is an idempotent journal entry, and the ledger health check confirms the balances still add up.
- **Reviews are hidden, never deleted.** Hide only abusive, false or off-topic reviews, not negative ones. A hidden review stops counting towards the rating and leaves the public profile. Logged as `review.hide` / `review.restore`.
- **Training money is never stuck.** A learner's fee is held in escrow until the provider marks them complete (provider paid, Hourpay keeps 15%) or the learner cancels within 48 hours (full refund). After that:
  - The learner can **report a problem** from Grow → Learn a skill. The provider gets an SMS and the fee stays held.
  - An enrolment is **overdue** when the course length plus 14 days (`overdueGraceDays`) has passed and it still isn't marked complete.
  - Both show in **Needs attention** (and on the Overview and the Training badge). Staff call both sides, then **refund the learner** (status `refunded`, full fee back) or **pay the provider** (same split as a normal completion). Each can happen once, needs a reason, is logged as `enrolment.refund` / `enrolment.complete`, and both sides get an SMS.
- **A course paused by staff stays paused.** New learners can't find or enrol in it, the business page hides it, and the provider can't switch it back on (they see the reason). Learners already enrolled keep their place. Logged as `program.pause` / `program.resume`; the provider gets an SMS.
- **A dispute can only be decided once.** Decisions are kept in `dispute_decisions`.

## Support WhatsApp number

**0813 377 4698** (`+2348133774698`) is the default for `SUPPORT_WHATSAPP_NUMBER`. It appears in:
- My Profile → Help
- the login screen
- the suspended-account notice
- every SMS listed above
- Admin → Settings and the support inbox

To receive and answer messages in the console, register this number in Meta's WhatsApp Business Cloud API and set `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET` and `WHATSAPP_VERIFY_TOKEN` (see README). Until then, Settings shows "Not connected" and replies are only logged.

## API

```
GET  /v1/admin/users?q=&status=&role=          GET /v1/admin/users/:id
POST /v1/admin/users/:id/status {action: suspend|reinstate, reason}
POST /v1/admin/users/:id/role   {role: user|admin, reason}
GET  /v1/admin/jobs?q=&status=                 POST /v1/admin/jobs/:id/remove {reason}
GET  /v1/admin/disputes?status=open|decided    POST /v1/admin/disputes/:shiftId/resolve {outcome: pay_full|pay_partial|refund, minutes?, note}
GET  /v1/admin/safety-events?status=active|open|acknowledged|resolved
POST /v1/admin/safety-events/:id {status: acknowledged|resolved, note}
GET  /v1/admin/withdrawals?status=             POST /v1/admin/withdrawals/:id {action: settle|fail, reason}
GET  /v1/admin/finance                         GET /v1/admin/audit?q=&before=
GET  /v1/admin/settings                        POST /v1/admin/support/tickets/:id/reopen
GET  /v1/admin/users/:id/reviews               POST /v1/admin/reviews/:id {hidden, reason}
GET  /v1/admin/custom-requests                 POST /v1/admin/custom-requests/map {skill, category}
GET  /v1/admin/training?filter=all|attention|live|paused&q=     GET /v1/admin/training/:id/enrollments
POST /v1/admin/training/:id {action: pause|resume, reason}       POST /v1/admin/enrollments/:id {action: refund|complete, reason}
POST /v1/enrollments/:id/issue {text}           (learner reports a problem)
GET  /v1/support/public-contact                (no login: WhatsApp link for the login screen)
```

Schema: `apps/api/src/migrations/005_admin_operations.sql`, `008_training_operations.sql` (code: `modules/training-ops.ts`). Tests: `apps/api/test/admin-ops.test.ts` (10 tests).

## Before launch

- The status/role check is one primary-key read per request. At scale, cache it for about 30 seconds in Redis and clear the entry when an admin changes the account.
- Give staff narrower roles (support agent, safety, finance) instead of a single "admin". The audit log already records who did what.
- Payouts settle instantly in the sandbox. With a real payment provider, its webhook should settle or reverse payouts, and the Settled/Failed buttons become the fallback for stuck ones.
