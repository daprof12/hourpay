# 08 · Reusable Components & States

> Package: `@hourpay/ui` (web, React + CSS vars) and `@hourpay/ui-native` (React Native). Same API names and props where possible.
> Every component ships with: Storybook story per state, a11y test (axe / RN a11y), light + dark snapshot, RTL-safe layout.

---

## 1. Universal interaction states

| State | Visual rule | A11y |
|---|---|---|
| **Default** | Token colours | — |
| **Hover** (pointer only) | Bg shifts one step (`brand → brand-hover`, surface → sunken) | — |
| **Focus-visible** | 2 px `--focus-ring` outline + 2 px offset `--focus-ring-offset` | Never removed |
| **Pressed / active** | `brand-pressed`, scale .98 (120 ms) | — |
| **Selected** | Brand border 1.5 px + brand-soft bg + check icon | `aria-selected` / `aria-pressed` |
| **Disabled** | 40% opacity on content, no pointer, keep layout | `aria-disabled`, still focusable if it needs a tooltip explaining why |
| **Loading** | Inline spinner replaces icon, label stays ("Funding…"). Width locked | `aria-busy="true"` |
| **Error** | Danger border + icon + message below | `aria-invalid`, `aria-describedby` |
| **Success** | Success icon + message. Stamps for money milestones | live region polite |
| **Empty** | Illustration (2-colour) + one sentence + one action | — |
| **Offline** | Top banner "You're offline. Showing saved jobs." Queued actions show a clock badge | live region |
| **Skeleton** | Sunken blocks matching final layout, shimmer off when reduced-motion | `aria-busy` on container |

---

## 2. Foundations

| Component | Props (key) | Notes |
|---|---|---|
| `ThemeProvider` | `mode: light \| dark \| system`, `density: comfortable \| dense` | Sets `data-theme` on `<html>`. Persists choice |
| `Text` | `variant: display \| title \| heading \| body \| label \| meta \| overline`, `tone` | Maps to type scale |
| `Money` | `kobo: number`, `size`, `showSign`, `perHour?` | Always mono, formats `₦3,000/h`, hides kobo when 0, `aria-label="3,000 naira per hour"` |
| `Duration` | `minutes`, `format: short \| long` | `4 h 30 m` / `4 hours 30 minutes` |
| `Icon` | `name`, `size: 16\|20\|24`, `label?` | Decorative unless label |
| `Stack`, `Cluster`, `Grid` | spacing tokens | Layout primitives |

## 3. Actions

### Button
- **Variants:** `primary` (brand fill), `secondary` (ink outline), `ghost`, `accent` (ochre fill, money actions such as "Fund job"), `danger` (destructive, outline), never SOS
- **Sizes:** `md` 48 px (default), `sm` 36 px (dense/admin), `lg` 56 px (sticky footer CTA)
- **Props:** `iconStart`, `iconEnd`, `loading`, `fullWidth`, `holdToConfirm?: ms`
- **States:** all universal states. `holdToConfirm` shows a left-to-right fill and announces "Hold to confirm"

### IconButton
48×48 hit area even when the icon is 20 px. A `label` is required.

### SOSButton (special)
- Variants: `bar` (full-width bottom bar during active shift), `fab` (56 px, header during visit)
- Interaction: **press-and-hold 1.5 s** → radial fill → haptic → triggers `onTrigger` (dial `tel:112` + alert API)
- States: `idle`, `holding` (fill progress), `triggered` (shows "Calling 112 · Contacts alerted · Safety team notified" with live checklist), `offline` (adds "Sending SMS alert")
- Never hidden by keyboard or sheets (z-index `--z-sos`). Not dismissible during an active incident

### LivenessCapture (special)
- **Props:** `reason` (shown as a "Why now" line), `mode: passive | active`, `nonce`, `onResult`, `allowFallbacks: ("active" | "video" | "hirerQr")[]`
- **States:** `intro` → `aligning` → `capturing` → `processing` → `passed` | `retry` (attempt n of 3) | `fallback` | `offline_pending` | `blocked`
- Oval guide that fills like the HourRing. Live hints (light, distance, angle) are also announced to screen readers. Screen-flash fill light in low light. `passed` shows stamp `VERIFIED · 14:02`
- Never overlays the SOS control. Android `FLAG_SECURE` on, front camera only, no gallery

### DoorHandshake (special)
- Worker view: hirer's verified photo, name, "Verified just now ✓", 4-digit code (mono, large), **Leave safely** (secondary, always visible), SOS
- Hirer view: worker's NIN-anchored photo **beside** the arrival selfie, match result, "Yes, this is the person at my door" (primary) / "This is not them" (danger outline), then the hirer's own LivenessCapture
- States: `waiting_worker`, `waiting_hirer` (10-min countdown), `verifying`, `verified`, `mismatch` ("Do not admit" / "You don't have to enter"), `timeout`

## 4. Inputs

| Component | Notes |
|---|---|
| `TextField` | Label always visible above. Helper text, counter, error. 52 px height, 16 px text |
| `PhoneField` | Fixed `+234` prefix, auto-formats `0803 123 4567` → E.164 |
| `OTPField` | 6 boxes, autofill (`autocomplete="one-time-code"`, Android SMS Retriever), paste support |
| `MoneyField` | Mono, ₦ prefix, numeric keypad, ±₦100 steppers, shows **guidance band** under ("Most electricians near you: ₦2,500–₦4,000/h"), warns below floor |
| `HoursStepper` | − / value / + with 0.5 h steps. Shows computed total live |
| `Select` / `Combobox` | Searchable, used for category (with "Use custom: '…'" option) |
| `DateTime` / `ScheduleBuilder` | Days-of-week chips + time range + start date + number of weeks |
| `LocationPicker` | Map pin + address search + landmark field ("Opposite …"). Shows privacy note "Exact address shared only after you confirm a worker" |
| `TextArea` + `AIDraftAssist` | "Draft with AI" button → streaming text → *Accept*, *Edit*, *Regenerate*. Shows "AI draft, please review" tag until edited |
| `VoiceNoteInput` (P1) | Hold to record, waveform, transcript preview |
| `PinPad` | Transaction PIN, shuffle-optional, biometric shortcut |
| `Checkbox`, `Radio`, `Switch`, `SegmentedControl` | 48 px rows |
| `FileUpload` / `MediaPicker` | Client-side compress, progress, retry, remove |
| `SearchBar` | With recent searches & category suggestions |

Validation: on blur + on submit. Never on every keystroke except money/length counters.

## 5. Display & data

| Component | Variants / states |
|---|---|
| **`JobTicket`** (signature) | Top: category icon, title, hirer name + rating + verification. Middle: `Money perHour`, hours/day × days, distance/area, start. **Perforated divider**. Stub: total `Money` + `Stamp FUNDED`. States: `default`, `new` (ochre dot), `applied` (offer sent), `countered`, `expiring` (countdown), `filled`, `closed`. Variants: `compact` (feed), `full` (detail), `invite` |
| **`Stamp`** | `FUNDED` (accent), `APPROVED` (success), `PAID` (brand), `DISPUTED` (danger), `PENDING` (muted), `VERIFIED+` (brand outline). Uppercase mono 12 px, 2 px border |
| `VerificationBadge` | L0 to L3 levels with icon + label. Tap explains what was checked |
| `TrustScore` | Ring 0–100 + label ("Very reliable") + breakdown sheet. `New` state shows no number |
| `RatingStars` | Read-only (with count) and input (48 px stars, labelled) |
| `WorkerCard` | Avatar (square), name, top category, rate, trust, distance, rehire count, `Invite` action. States: `available-now` (green dot + label), `busy`, `invited`, `offered` |
| `OfferRow` | Worker summary + offered rate (vs posted, delta shown `+₦500`) + Accept / Counter / Decline. States: `pending`, `countered`, `accepted`, `declined`, `expired` |
| `TimesheetRow` | Date, clock-in/out (mono), breaks, billable, status stamp. Expand → GPS/selfie proof thumbnails |
| `HourRing` | Shift progress (elapsed vs scheduled), overtime turns ring clay |
| `BalanceCard` | Withdrawable (hero), with Escrow / Pending / Available split bar |
| `LedgerItem` | Icon, description, ref ID (mono), amount (+/−), status |
| `Avatar` | Square 6 px radius. Initials fallback on category tint |
| `Tag` / `Chip` | Filter (toggle), input (removable), status |
| `ProgressSteps` | Posting stepper (4 steps), KYC levels |
| `MapView` | Clustered job pins showing rate labels (`₦3k`), user radius circle, watch areas |
| `EmptyState`, `ErrorState`, `OfflineBanner`, `Skeleton*` | Per list type |
| `ReviewCard` | Category, stars, sub-scores, text, "Would rehire ✓", date |

## 6. Feedback & overlays

| Component | Notes |
|---|---|
| `BottomSheet` | Snap points (40%, 90%), drag handle, focus trap, `Esc`/back closes (except SOS incident) |
| `Dialog` | Destructive confirms only. Title states the consequence ("Cancel job and refund ₦26,400?") |
| `Toast` | Bottom above nav, 4 s, with action ("Undo"). Never used for money confirmations (use a full receipt screen) |
| `Banner` | Inline page-level: info, warning, offline, verification-needed |
| `Tooltip` / `InfoPopover` | Tap-to-open on touch |
| `ReceiptScreen` | Full-screen success for money: stamp animation, amount, ref, share/download |
| `CountdownChip` | Offer expiry, auto-approval timer (mono) |

## 7. Navigation

| Component | Notes |
|---|---|
| `BottomNav` | 4 tabs + badge counts. Hides on scroll down, shows on scroll up. Never hides during active shift |
| `SideRail` | ≥ 1024 px. Collapsible to icons |
| `TopBar` | Title, back, mode switch (Work ↔ Hire), notifications, SOS (during visit) |
| `ModeSwitch` | Segmented "Find work / Hire". Changes nav set and accent of top bar line |
| `Tabs` | Underline style, scrollable |
| `ActiveShiftBar` | Persistent strip above nav: hour ring, elapsed, "Clock out", SOS |

## 8. Admin-specific (dense)
`DataTable` (sortable, column chooser, bulk select, sticky header, keyboard nav), `FilterBar`, `CaseHeader` (SLA timer, assignee, priority), `EvidenceViewer` (split panes: timesheet, map replay, chat, media), `LedgerExplorer` (T-account view), `IncidentMap` (live SOS trails), `ReasonCodeSelect`, `MakerCheckerPanel`, `AuditTrail`, `JSONDiff` (config versions).

---

## 9. Screen inventory (MVP)

**Both:** Liveness check (step-up) · Verification activity · Agent video check booking.

**Worker:** Splash · Phone · OTP · Intent · NIN · Selfie · Door Handshake (worker) · Presence check · Categories & rates · Availability & radius · Portfolio · Feed (list/map) · Filters · Job detail · Offer/Counter sheet · Chat · Engagement detail · Clock-in (geofence/selfie/QR) · Active shift · Timesheets · Wallet · Withdraw · Receipt · Profile (public preview) · Trust report · Verification centre · Safety contacts · Settings · Help · Report.

**Hirer:** Door Handshake (hirer) · On-site contacts ·  Home · Post job (4 steps: What / When & where / Pay / Review & fund) · Fund (virtual account / card) · Offers board · Worker profile · Engagement · Live attendance · Timesheet approval · Dispute · Rate & review · Saved workers.

**Business (web):** Workspace dashboard · Team & roles · Bulk post · Roster · Bulk approvals · Invoices · Exports.

**Admin:** Overview · Safety centre · User 360 · KYC queue · Jobs · Disputes · Ledger · Payouts · Reconciliation · Catalog · Pricing · Risk rules · Moderation · Partners · Comms · Reports · Compliance (DSR) · Admin users & roles · Audit log.

## 10. Component contract example (TypeScript)

```ts
export type JobTicketProps = {
  job: {
    id: string;
    title: string;
    category: { id: string; name: string; icon: string };
    rateKobo: number;            // per hour
    hoursPerDay: number;
    days: number;
    mode: "physical" | "remote" | "hybrid";
    area: string;                // "Bodija, Ibadan"
    distanceM?: number;
    startsAt: string;            // ISO
    funded: boolean;
    hirer: { name: string; rating?: number; level: 0 | 1 | 2 | 3 };
  };
  variant?: "compact" | "full" | "invite";
  state?: "default" | "new" | "applied" | "countered" | "expiring" | "filled" | "closed";
  expiresAt?: string;
  onOpen?: (id: string) => void;
  onQuickAccept?: (id: string) => void;
};
```
