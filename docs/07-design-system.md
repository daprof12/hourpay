# 07 · Design System: "The Time Card"

> Tokens: [`design-system/tokens.css`](../design-system/tokens.css) · [`design-system/tokens.json`](../design-system/tokens.json) (DTCG) · Live preview: [`design-system/preview.html`](../design-system/preview.html)

---

## 1. Concept

Hourpay sells **hours**, and **trust** is what makes them sell. The visual language borrows from the objects Nigerians already trust as proof that work and money happened: **the time card, the receipt, the rubber stamp and the ledger book.**

| Motif | Where it appears | Why |
|---|---|---|
| **Paper & ink** | Warm off-white canvas, green-black ink text | Feels like a document, not a slot machine. Calm and adult |
| **Receipt / ticket stub** | Job cards, timesheets, payouts. Perforated edge separates "the job" from "the money" | Instantly reads as "this is an official record" |
| **Rubber stamp** | `FUNDED`, `APPROVED`, `PAID`, `VERIFIED+` status marks: uppercase, tracked, 2 px border, square-ish | Stamps mean authority and finality in Nigerian offices |
| **Monospaced figures** | Every amount, rate, duration and timestamp | Tabular alignment. Numbers look counted, not decorated |
| **Hour ring** | Shift progress, countdowns | One custom icon family element tied to the product's unit |

### What we explicitly avoid (anti-generic-AI checklist)
- ❌ Purple/blue gradients, glassmorphism, neon glows, blurred orbs
- ❌ Everything rounded to pills. Hourpay uses modest radii (6–16 px)
- ❌ Emoji-as-icons and 3D illustrated mascots
- ❌ Generic stock "diverse team high-fiving" imagery. Use **real worker photography** (hands at work, tools, finished jobs), shot in Nigeria, with consent
- ❌ Center-aligned hero + three feature cards. Product screens lead with the task
- ❌ Drop shadows everywhere. Hierarchy comes from borders, spacing and type weight. Shadows only for sheets and overlays

---

## 2. Colour

### 2.1 Roles
| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg-canvas` | `#F5F1E8` paper | `#111412` | App background |
| `--bg-surface` | `#FFFDF8` | `#181C19` | Cards, sheets |
| `--bg-sunken` | `#ECE6D8` | `#0D100E` | Inputs, wells, timesheet rows |
| `--text-primary` | `#1B1F1C` | `#EDE8DC` | Body, titles |
| `--text-secondary` | `#4A514C` | `#B9B5A9` | Supporting text |
| `--text-muted` | `#626862` | `#8D8A80` | Meta (min 4.5:1 on canvas) |
| `--brand` | **Kola green** `#155E4B` | `#4FBF97` | Primary actions, links, selected |
| `--accent` | **Ochre** `#D99A1E` | `#E8B04A` | Money highlights, "Funded" stamp fill, rate chips. **Fill only in light mode, never text** |
| `--warm` | **Clay** `#B5532F` | `#D77650` | Category illustrations, Pro badge, warmth accents |
| `--success` / `--warning` / `--danger` / `--info` | see tokens | see tokens | Status, always with icon + label |
| `--sos-bg` | `#C0321F` | `#D63A26` | SOS only. Never reused for other "danger" buttons |

**Why these colours:** kola-nut green and ochre come from Nigerian markets, earth and adire dye. They feel local without using the national flag. Green also reads as "money/go" and ochre as "gold/hours". Clay adds warmth so the product doesn't feel like a bank.

### 2.2 Contrast (WCAG 2.2)
| Pair | Ratio | Pass |
|---|---|---|
| text-primary on canvas (light) | ~15.8:1 | AAA |
| text-muted on canvas (light) | ~5.0:1 | AA |
| white on brand (light) | ~7.4:1 | AAA |
| ink on accent fill | ~8.2:1 | AAA |
| text-primary on canvas (dark) | ~15:1 | AAA |
| on-brand `#0B1F18` on brand (dark) | ~8.6:1 | AAA |
| white on SOS (light / dark) | ~5.6 / ~4.7:1 | AA |

> Validate with automated checks in CI (`@adobe/leonardo-contrast-colors` or `wcag-contrast`) whenever a token changes.

### 2.3 Theming rules
- Theme follows the OS by default. A manual override (Light / Dark / System) in Settings persists per device
- Dark mode is not inverted light mode. Surfaces get **lighter as they rise** (canvas < surface < raised). Brand shifts to a lighter tint for contrast
- Images: apply `filter: brightness(.92)` in dark mode to user photos to reduce glare
- Charts and maps use themed tile styles (custom light and dark map styles)

---

## 3. Typography

| Family | Use | Why |
|---|---|---|
| **Schibsted Grotesk** (400/500/600/700) | All UI text | A newspaper-heritage grotesk: sturdy, slightly condensed, very legible at small sizes, and not the default Inter look |
| **IBM Plex Mono** (500/600) | Amounts, rates, times, IDs, codes | Tabular numerals, clear `0/O` and `1/l`, receipt feel |
| System fallback | Data-saver mode | Zero font download on 2G |

### Scale (mobile → desktop)
| Token | Size | Line | Weight | Use |
|---|---|---|---|---|
| `text-3xl` | 36 → 44 | 1.15 | 700 mono | Wallet balance, earnings hero |
| `text-2xl` | 28 → 32 | 1.15 | 700 | Screen title |
| `text-xl` | 22 | 1.2 | 600 | Section title, job title on detail |
| `text-lg` | 18 | 1.45 | 600 | Card title |
| `text-md` | 16 | 1.45 | 400 | Body, inputs (≥16 to avoid iOS zoom) |
| `text-sm` | 14 | 1.45 | 400/500 | Secondary, labels |
| `text-xs` | 12 | 1.4 | 600 caps +0.08em | Stamps, overlines, meta |

Rules: max 2 weights per screen besides stamps · line length 45–75 ch · numerals always mono · never all-caps for sentences (only stamps/overlines).

---

## 4. Space, layout, grid

- **4-pt** spacing scale (`--space-1` … `--space-16`)
- **Mobile (< 768):** 4-column grid, 16 px margins, 12 px gutters, bottom nav 64 px + safe-area inset
- **Tablet (768–1023):** 8 columns, 24 px margins, list-detail split for Jobs
- **Desktop (≥ 1024):** 12 columns, max 1200 px. Left rail nav (240 px) + content + optional right panel (360 px) for offers/chat
- Touch targets ≥ 48×48 dp. Spacing between adjacent targets ≥ 8 px
- **Thumb zone:** primary action pinned to the bottom on mobile (sticky footer with safe-area padding)

## 5. Shape & elevation
| Element | Radius | Elevation |
|---|---|---|
| Buttons, inputs, chips | 6 px (chips 999 for filter chips only) | none, 1.5 px border |
| Cards / tickets | 10 px + perforation notch | border only |
| Bottom sheets / dialogs | 16 px top | `--shadow-sheet` + scrim |
| Stamps | 2 px | 2 px border, rotated −2° only on success moments (once, not in lists) |

## 6. Iconography
- **Phosphor Icons (Regular / Bold)**, 24 px grid, 1.5 px stroke feel. Consistent, open-source and has a rich trades and tools set
- Custom set (same grid) for categories missing from libraries: tiler trowel, POP, adire, generator, okada/keke, Islamic teacher (book + crescent-neutral), farm hoe
- Icons always paired with a text label in navigation and status

## 7. Motion
| Interaction | Duration | Easing |
|---|---|---|
| Press feedback | 120 ms | ease-out (scale .98) |
| Sheet open/close | 320 ms / 200 ms | ease-out / ease-in-out |
| Stamp appear ("APPROVED") | 200 ms | scale 1.15 → 1 + opacity |
| Hour ring progress | linear, ticks every minute |
| SOS hold | 1.5 s radial fill | linear (it is a timer) |

Respect `prefers-reduced-motion` (durations → 0, no scale). No looping animations except live-status dots.

## 8. Imagery & illustration
- Real photography of Nigerian workers at work (consented, paid shoots). Warm grade, natural light
- Spot illustrations: flat 2-colour (ink + ochre or clay), hand-cut paper texture, used only in empty states and onboarding
- Avatars: photo required for L1+. Fallback = initials on a category-tinted square (not a circle, to match the stamp/ticket language)

## 9. Voice in UI
See [UX research §6](05-UX-research.md#6-content--voice). Words: *hours, rate, funded, approved, paid, rehire*. Never: *gig, hustle, task-rabbit tone*.

## 10. Platform implementation
| Platform | How tokens flow |
|---|---|
| Figma | Tokens Studio ↔ `tokens.json` (Git sync). Variables with Light/Dark modes |
| Web (Next.js PWA) | Style Dictionary → `tokens.css` CSS variables → Tailwind theme `extend` maps to vars |
| React Native (Expo) | Style Dictionary → `tokens.ts` + `useTheme()` hook. `Appearance` API for system theme |
| Admin console | Same tokens, "dense" density mode (`--tap-min: 36px`, `--text-md: 14px`) |

Versioning: tokens are semver'd in the `@hourpay/tokens` package. Breaking renames go through deprecation aliases for one minor version.
