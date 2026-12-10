# 17 · Skills flows: test record (Get vetted, Learn a skill)

A record of a full walkthrough of the two skills flows in the app, using seeded mock data, on **6 December 2026**. It lists every step: who did it, on which screen, what we expected and what happened, with screenshots. It also lists what we found and fixed. The rules behind these flows are in [14 · Skills assessment & training](14-skills-assessment-and-training.md). The face-check rules are in [13 · Liveness](13-liveness-and-identity-assurance.md).

## 1. Setting up

```powershell
npm run dev -w apps/api        # API on :4000 (no .env: AI off, so online tests come from the question bank)
npm run dev -w apps/web        # web on :5173
npm run seed:skills -w apps/api
```

The seed is `apps/api/scripts/seed-skills.ts`. It goes through the real API, so the money moves through the ledger the normal way. Running it again keeps what's there and only adds what's missing.

| Phone | Name | Role in the test |
|---|---|---|
| 0800 000 0000 | Hourpay Admin | Approves the two businesses (CAC checked) |
| 0809 300 0001 | Adaeze Okonkwo | Owns **Lagos Trade Skills Hub (test)**, Yaba. Runs courses and is an assessment centre for plumber, painter, tiler and mechanic. Adaeze is also an assessor there. |
| 0809 300 0002 | Musa Ibrahim | Assessor at the Hub for the same four trades |
| 0809 300 0003 | Fatima Sani | Owns **Abuja Digital Academy (test)**, Wuse. Online courses only. |
| 0809 300 0010 | Chinedu Eze | Candidate with nothing done yet. Trades: plumber, painter, data analyst. ₦60,000 in the wallet. |
| 0809 300 0011 | Grace Adebayo | Learner with nothing done yet. ₦150,000 in the wallet. |
| 0809 300 0012 | Yusuf Bello | Candidate part-way through: the mechanic online test is passed and its practical is booked; the painter practical is checked in and waiting for a result |
| 0809 300 0013 | Bola Ogun | Learner enrolled in the Hub's *Interior painting and finishing* course, waiting to be marked complete |

**Mock data.**
- *Question bank* (6 questions each, with known answers): mechanic, graphic designer and accountant. Data analyst uses the existing bank.
- *Hub courses*: Plumbing basics ₦45,000, Interior painting ₦30,000, Auto mechanic ₦60,000 (hybrid).
- *Academy courses*: UI design with Figma ₦40,000, Data analysis with Excel and SQL ₦35,000, Graphic design ₦25,000.

**How the test was run.**
- **One person per phone.** Each person signed in on their own simulated phone (a separate device ID). This matters because the fraud controls compare phones.
- **Face checks.** The browser pane has no camera, so face checks went through the mock liveness endpoints (`POST /v1/liveness/sessions`, then `/v1/liveness/mock/capture`). The app's face-check sheet appeared at the right moments.

## 2. Get vetted: online test (Chinedu, data analyst)

| # | Who | Screen | Action | Expected | Observed |
|---|---|---|---|---|---|
| 1 | Chinedu | Grow → Get vetted | Open | Each of his trades shows how it's assessed and the fee | ✅ Painter: practical, ₦5,000. Data analyst: online, ₦2,000. Plumber: online + practical, ₦6,000. |
| 2 | Chinedu | Pay sheet | Get vetted · ₦2,000 → Pay | The sheet explains the steps, then pays from the wallet into escrow | ✅ On a new phone, a face check came first. ⚠️ Its wording blamed the Large Transaction Shield (fixed: F2). |
| 3 | Chinedu | Assessment | Start test | Online test with a 15-minute timer | ✅ 6 questions from the bank |
| 4 | Chinedu | Test | Answer and submit | Graded straight away | ✅ 100%, passed |
| 5 | Chinedu | Assessment | — | Vetted badge, valid 24 months | ✅ "Vetted", valid until December 2028 |

![Grow: get vetted](img/skills-flows/v01-grow-get-vetted.jpg) ![Pay](img/skills-flows/v02-pay-online.jpg) ![Paid](img/skills-flows/v03-paid-start-test.jpg)
![Test](img/skills-flows/v04-online-test.jpg) ![Passed](img/skills-flows/v05-online-passed.jpg) ![Vetted](img/skills-flows/v06-vetted.jpg)

## 3. Get vetted: practical at a centre (Chinedu, painter)

| # | Who | Screen | Action | Expected | Observed |
|---|---|---|---|---|---|
| 1 | Chinedu | Grow → Painter | Pay ₦5,000 → Book | Approved centres for painter, nearest first | ✅ The Hub, "Verified", with distance |
| 2 | Chinedu | Book | Pick the Hub, Tue 8 Dec 09:00 | Booked | ✅ |
| 3 | Chinedu | Assessment | Check in | A face check on his own phone, then a 6-digit code | ✅ Code shown with its expiry time |
| 4 | Adaeze | Business → Assessment centre | Enter the code on **Chinedu's** phone | Refused | ✅ "The candidate must check in on their own phone, not the assessor's" |
| 5 | Musa | Same | Enter the code on a phone he had shared with Chinedu earlier | Refused | ✅ "You and this candidate have used the same phone, so another assessor must take this one" |
| 6 | Adaeze | Same, on her own phone | Enter the code | Checked in. Her screen shows the candidate's face-check time and ID match. | ✅ "Their live face check passed at 22:26 (ID match 96%)… Trades on this visit: Painter". ⚠️ Pressing Enter did nothing (fixed: F6). |
| 7 | Chinedu | Grow | Open | His painter practical shows as in progress | ❌ It disappeared and "Get vetted · ₦5,000" showed again (fixed: F1) |
| 8 | Chinedu | Assessment | Finish · face check | A second face check, then "the assessor is recording your result" | ✅ |
| 9 | Adaeze | Assessment centre | Record result → Passed, 82, notes → Sign result | A face check to sign the result; the centre's share is held for 14 days | ✅ "Result recorded. The centre's share is paid 14 days after a result". The row shows "Paid from 20 Dec · PASSED". |
| 10 | Chinedu | Assessment | Open | Vetted, with the assessor's notes and a way to the certificate | ✅ Vetted and notes. ❌ No certificate link and no practical score (fixed: F3). |
| 11 | Anyone | `/v/HP-PAI-…` | Open the certificate | Genuine and valid, with a QR code; no phone number or NIN shown | ✅ |

![Book](img/skills-flows/v07-book-centre.jpg) ![Booked](img/skills-flows/v08-booked.jpg) ![Code](img/skills-flows/v09-checkin-code.jpg)
![Console](img/skills-flows/v10-assessor-console.jpg) ![Same phone](img/skills-flows/v11-same-phone-refused.jpg) ![Shared phone](img/skills-flows/v12-shared-phone-refused.jpg)
![Checked in](img/skills-flows/v13-checked-in.jpg) ![Finish](img/skills-flows/v14-finish.jpg) ![Finished](img/skills-flows/v15-finished.jpg)
![Record](img/skills-flows/v16-record-result.jpg) ![Signed](img/skills-flows/v17-result-signed.jpg) ![Vetted painter](img/skills-flows/v18-vetted-painter.jpg) ![Certificate](img/skills-flows/v19-certificate.jpg)

## 4. Learn a skill (Grace enrols; Bola completes)

| # | Who | Screen | Action | Expected | Observed |
|---|---|---|---|---|---|
| 1 | Fatima / Adaeze | Business console | Open | Courses with prices, seats, learners | ✅ |
| 2 | Grace | Grow → Learn a skill | Search "figma" | Matches UI designer | ✅ *UI design with Figma*, ₦40,000, Abuja Digital Academy, "Verified business" |
| 3 | Grace | Enrol sheet | Pay & enrol · ₦40,000 | Fee held by Hourpay until the provider marks her complete; a full refund if she cancels within 48 hours | ✅ On a new phone, a face check came first (same wording issue as F2). Then "My training" shows *Learning* and "Cancel (full refund)". ⚠️ The course still said 30 seats left (fixed: F5). |
| 4 | Adaeze | Business → Learners | Mark complete (Bola) | The provider is paid 85% (₦25,500 of ₦30,000) and Hourpay keeps 15% | ✅ "₦25,500 paid to your wallet". The row shows *Completed*. |
| 5 | Bola | Grow → Learn a skill | Open | Completed, and a next step towards getting vetted | ✅ "Completed. It shows on your public profile" and "Get vetted in Painter →" |
| 6 | Bola | Same | Tap "Get vetted in Painter →" | Opens Get vetted with Painter on it | ❌ Stayed on Learn. Bola also hadn't listed painter as a trade, so Get vetted only said "Add your trades in Me first" (fixed: F4). |
| 7 | Bola | Me → Skills | "Add Painter to your skills →", then enter a rate | Painter is chosen already; she only adds her rate | ✅ Then Grow → Get vetted shows Painter · ₦5,000 |

Adding a trade needs a location: the phone's GPS, or the states and cities she picks. The browser pane has no GPS, so step 7 used a set location (Yaba).

![Provider console](img/skills-flows/l01-provider-console.jpg) ![Courses](img/skills-flows/l02-learn-list.jpg) ![Enrol](img/skills-flows/l03-enrol-sheet.jpg)
![Enrolled](img/skills-flows/l04-enrolled.jpg) ![Learners](img/skills-flows/l05-learners.jpg) ![Complete](img/skills-flows/l06-marked-complete.jpg)
![Learner completed](img/skills-flows/l07-learner-completed.jpg) ![Add skill](img/skills-flows/l08-add-skill.jpg) ![Ready to vet](img/skills-flows/l09-ready-to-vet.jpg)

## 5. Findings

| # | Finding | Severity | Status |
|---|---|---|---|
| F1 | Once checked in, a practical dropped off Grow and "Get vetted · ₦5,000" showed again, so the candidate couldn't reach **Finish**. The API's `next` was empty for `checked_in`. | High: blocks the flow | **Fixed.** `next` is now `"finish"`, so Grow shows "At the centre · Continue". |
| F2 | On a new phone, the face check for a small payment (₦2,000 fee, ₦40,000 course, both under the ₦50,000 shield) said "protected by your Large Transaction Shield". | Medium: misleading | **Fixed.** When only the new phone triggers the check, it says "You're on a new phone or browser, so we check it's really you first." |
| F3 | The Vetted screen had no way to the certificate and didn't show the practical score | Medium | **Fixed.** It shows "Practical: 82% · pass mark 70%" and a **See your certificate** button. The API returns `certificate` on the assessment. |
| F4 | "Get vetted in Painter →" after a course didn't switch tabs. If the learner hadn't listed the trade, it led nowhere useful. | Medium: breaks the learn-to-vetted hand-off | **Fixed.** The Grow tab follows the URL (`?tab=vetted`). A learner without the trade sees **Add Painter to your skills →**, which opens Me → Skills with Painter already chosen. |
| F5 | Seats left didn't update after enrolling | Low | **Fixed.** The course list reloads after you enrol or cancel. |
| F6 | Pressing Enter in the assessor's check-in box did nothing | Low | **Fixed.** It's a form now, so Enter checks the candidate in. |
| F7 | One check-in code checked the candidate in for **every** practical booked at that centre, including Yusuf's mechanic practical booked for the next day. That one showed "Not finished · Record result" a day early. | Medium: wrong state, and an assessor could sign a practical on the wrong day | **Fixed.** The code covers the practical being checked in plus any others at that centre **on the same day** (Lagos time). |
| F8 | The online-test intro said the questions were "written for you" and that a face check would come first. Without AI the questions come from the bank, and a recent face check on the same phone counts. | Low: wording | **Fixed.** The wording is now true either way. |
| F9 | The seeded Hub address showed as "Yaba, Yaba, Lagos" | Low: seed only | **Fixed** in the seed and in the dev database |
| F10 | Once a practical is booked, it can't be cancelled or moved in the app. Cancelling is only possible before anything starts. | Product gap | **Fixed** (§5a). Reschedule up to 2 hours before (twice). Cancel up to 24 hours before: practical-only refunds the fee; online + practical keeps the online result. A missed practical can only be rescheduled. |
| F11 | A candidate can check in on any day, not only the day of the booking. Chinedu checked in on 6 Dec for an 8 Dec slot. | Product gap | **Fixed.** Check-in only on the booked day (Lagos time), or in the hour before the slot. |
| F12 | It wasn't said anywhere that **online + practical** trades need both parts passed to be Vetted and get the certificate | Clarity | **Fixed.** The rule was already enforced: the online pass only unlocks booking. It's now stated on the Grow card, in the pay sheet, on the online result screen and on the assessment page. |

**Worked as designed:**
- The candidate must check in on their own phone.
- Assessors who share a phone, work history or centre with the candidate are blocked.
- There's a face check at the end of the practical, and the assessor signs the result with a face check.
- The centre's share is held for 14 days.
- The training money splits 85/15.
- Learners can cancel within 48 hours for a full refund.
- The certificate page doesn't show the phone number or NIN.

## 5a. Follow-up: moving, cancelling and the booked day (F10–F12)

Re-tested in the app as Chinedu with a tiler practical (₦5,000) booked at the Hub for Wed 9 Dec.

| # | Screen | Action | Expected | Observed |
|---|---|---|---|---|
| 1 | Assessment | Open on 6 Dec | No check-in button; the day shown; Reschedule and Cancel | ✅ "Check in on Wednesday, 9 December…", **Reschedule** and **Cancel and refund ₦5,000** |
| 2 | Assessment | Reschedule → Thu 10 Dec 11:00 → Move practical | The current centre and time are filled in; the booking moves; the changes left go down | ✅ "Practical moved". It now shows "Reschedule (1 left)". |
| 3 | Assessment | Cancel and refund ₦5,000 | Full refund (practical-only, more than 24 hours ahead) | ✅ "₦5,000 refunded to your wallet". Tiler shows "Get vetted · ₦5,000" again. |
| 4 | Grow → Plumber | Get vetted · ₦6,000 | A note that both parts are required | ✅ The card says "Pass both parts to be Vetted and get your certificate". The pay sheet explains that passing only the online test doesn't make you Vetted. |

The missed-practical and within-24-hours cases are covered by tests, because they need the clock moved.

![Booked, not today](img/skills-flows/v20-booked-not-today.jpg) ![Rescheduled](img/skills-flows/v21-rescheduled.jpg) ![Both parts](img/skills-flows/v22-both-parts-note.jpg)

## 6. Tests added

`apps/api/test/vetting-controls.test.ts`:
- *A check-in code covers only practicals booked for that day; the candidate can find Finish; a pass links the certificate* (F1, F3, F7).
- *On a new phone, a small payment's face check says the new phone is why (not the shield)* (F2).

- *A practical checks in only on its day, can be moved twice, and cancelled up to 24 h before (practical-only refunds)* (F10, F11).
- *Within 2 h a practical can't be moved or cancelled; a missed one can only be rescheduled* (F10, F11).
- *Online + practical: passing online alone isn't Vetted; cancelling the booking keeps the online result* (F10, F12).

All 21 test files and 152 tests pass. The API and web typechecks are clean.
