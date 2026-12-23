import type { FastifyInstance } from "fastify";
import { feesOf, JOB_FEES } from "../lib/fees.js";
import type { Db } from "../db.js";
import { config } from "../config.js";
import { notFound } from "../lib/util.js";
import { countryOf, timeZoneOf } from "../lib/countries.js";
import { money } from "../lib/money.js";
import { requireUser } from "./auth.js";
import { costPreview } from "./marketplace.js";
import { shiftAmounts } from "./work.js";

/**
 * Wallet receipts: one journal entry seen from the signed-in user's wallet, with what it was for and how the amount
 * was worked out (hours × rate, fees, commission, bank details). Only entries that moved money in or out of the
 * user's own available balance can be opened.
 */

export const receiptRef = (entryId: string) => `HP-${String(entryId).slice(0, 8).toUpperCase()}`;

const TITLE: Record<string, string> = {
  funding: "Money added", job_funding: "Job funded", engagement_escrow: "Rate agreed with worker", shift_release: "Shift paid",
  escrow_refund: "Unused job money returned", withdrawal: "Withdrawal", payout_reversed: "Withdrawal returned",
  training_payment: "Training fee", training_refund: "Training refunded", training_payout: "Training payout",
  commission_payment: "Commission paid to Hourpay", direct_settlement: "Cash/transfer day settled",
  assessment_fee: "Skill assessment fee", assessment_refund: "Assessment refunded", assessment_settled: "Assessment centre share",
};

type Tone = "ok" | "pending" | "danger";
interface Receipt {
  id: string; ref: string; kind: string; title: string; direction: "in" | "out"; amountKobo: number; at: string;
  status: { label: string; tone: Tone }; memo: string | null;
  details: { label: string; value: string; mono?: boolean }[];
  breakdown: { label: string; amountKobo: number; total?: boolean }[];
  note: string | null;
}

const hrs = (m: number) => `${(m / 60).toFixed(2).replace(/\.?0+$/, "")} h`;
const pct = (bps: number) => `${bps / 100}%`;
/** The share `part` is of `whole`, as a label: from the amounts actually booked, not today's rate. */
const shareOf = (part: number, whole: number) => pct(whole ? Math.round((part * 10_000) / whole) : 0);
const short = (name: string | null) => {
  if (!name) return "–";
  const [a, b] = name.trim().split(/\s+/);
  return b ? `${a} ${b[0]}.` : a;
};

export function receiptRoutes(app: FastifyInstance, db: Db) {
  app.get("/v1/wallet/transactions/:id", { preHandler: requireUser }, async (req) => {
    const uid = req.user!.id;
    const id = (req.params as any).id as string;
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("Transaction");
    const je = await db.one(
      `SELECT je.*, sum(p.amount_kobo)::bigint AS mine
         FROM journal_entries je JOIN postings p ON p.entry_id=je.id JOIN ledger_accounts a ON a.id=p.account_id
        WHERE je.id=$1 AND a.owner_type='user' AND a.owner_id=$2 AND a.kind='available'
        GROUP BY je.id`,
      [id, uid],
    );
    if (!je) throw notFound("Transaction");
    const country = await countryOf(db, uid), timeZone = timeZoneOf(country);
    const naira = (k: number) => money(k, country); // a wallet only ever has its own country's money in it
    const dt = (d: string | Date | null) => (d ? new Date(d).toLocaleString("en-NG", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone }) : "–");
    const amount = Number(je.mine);
    const r: Receipt = {
      id: je.id, ref: receiptRef(je.id), kind: je.kind, title: TITLE[je.kind] ?? je.kind.replace(/_/g, " "),
      direction: amount >= 0 ? "in" : "out", amountKobo: Math.abs(amount), at: je.created_at,
      status: { label: "Successful", tone: "ok" }, memo: je.memo, details: [], breakdown: [], note: null,
    };
    const d = (label: string, value: unknown, mono = false) => { if (value != null && value !== "") r.details.push({ label, value: String(value), mono }); };
    const b = (label: string, amountKobo: number, total = false) => r.breakdown.push({ label, amountKobo, total });

    switch (je.ref_type) {
      case "shift": {
        const s = await db.one(
          `SELECT s.*, e.rate_kobo, e.pay_type, e.days AS eng_days, e.worker_id, e.hirer_id, j.title, j.area, j.city, w.name AS worker, h.name AS hirer,
                  CASE WHEN j.category='custom' THEN j.custom_skill ELSE c.name END AS skill, ${JOB_FEES}
             FROM shifts s JOIN engagements e ON e.id=s.engagement_id JOIN jobs j ON j.id=e.job_id JOIN categories c ON c.slug=j.category
             JOIN users w ON w.id=e.worker_id JOIN users h ON h.id=e.hirer_id WHERE s.id=$1`,
          [je.ref_id],
        );
        if (!s) break;
        const a = shiftAmounts(Number(s.rate_kobo), s.billable_minutes ?? 0, s.pay_type, s.eng_days, feesOf(s));
        const worker = s.worker_id === uid;
        d("Job", s.title);
        d("Skill", s.skill);
        d(worker ? "Hirer" : "Worker", short(worker ? s.hirer : s.worker));
        d("Where", [s.area, s.city].filter(Boolean).join(", "));
        d("Shift", `Day ${s.day_index + 1} · ${new Date(s.scheduled_start).toLocaleDateString("en-NG", { weekday: "short", day: "numeric", month: "short", timeZone })}`);
        if (s.clock_in_at) d("Clocked in – out", `${new Date(s.clock_in_at).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit", timeZone })} – ${s.clock_out_at ? new Date(s.clock_out_at).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit", timeZone }) : "–"}`);
        d("Approved", s.approved_by === s.hirer_id ? `By the hirer, ${dt(s.approved_at)}` : `Automatically, ${dt(s.approved_at)}`);
        b(`${hrs(s.billable_minutes ?? 0)} × ${naira(Number(s.rate_kobo))}/h`, a.gross);
        if (worker) {
          b(`Hourpay fee (${pct(feesOf(s).workerBps)})`, -a.workerFee);
          b("You received", a.workerNet, true);
        } else {
          b(`Service fee (${pct(feesOf(s).employerBps)})`, a.employerFee);
          b("Paid from escrow", a.releaseTotal, true);
        }
        break;
      }
      case "job": {
        const j = await db.one(
          `SELECT j.*, CASE WHEN j.category='custom' THEN j.custom_skill ELSE c.name END AS skill FROM jobs j JOIN categories c ON c.slug=j.category WHERE j.id=$1`,
          [je.ref_id],
        );
        if (!j) break;
        d("Job", j.title);
        d("Skill", j.skill);
        d("Where", [j.area, j.city].filter(Boolean).join(", "));
        d("Starts", dt(j.starts_at));
        if (je.kind === "job_funding") {
          const c = costPreview(Number(j.rate_kobo), Number(j.hours_per_day), j.days, j.headcount, j.pay_type, feesOf(j));
          b(j.pay_type === "fixed"
            ? `${j.headcount} worker${j.headcount > 1 ? "s" : ""} × fixed price ${naira(Number(j.rate_kobo))} (${j.days} day${j.days > 1 ? "s" : ""})`
            : `${j.headcount} worker${j.headcount > 1 ? "s" : ""} × ${Number(j.hours_per_day)} h × ${j.days} day${j.days > 1 ? "s" : ""} × ${naira(Number(j.rate_kobo))}/h`, c.grossKobo);
          b(`Service fee (${pct(feesOf(j).employerBps)})`, c.serviceFeeKobo);
          b("Held in escrow", c.totalKobo, true);
          r.note = "This money is held safely and only released for hours you approve. Anything unused comes back to your wallet.";
        } else {
          r.note = j.status === "cancelled" ? `The job was closed${j.removed_reason ? `: ${j.removed_reason}` : ""}. Money not used for approved hours came back to your wallet.` : "Money not needed for approved hours came back to your wallet.";
        }
        break;
      }
      case "engagement": {
        const e = await db.one(
          `SELECT e.*, j.title, j.rate_kobo AS posted_rate, w.name AS worker FROM engagements e JOIN jobs j ON j.id=e.job_id JOIN users w ON w.id=e.worker_id WHERE e.id=$1`,
          [je.ref_id],
        );
        if (!e) break;
        d("Job", e.title);
        d("Worker", short(e.worker));
        d("Posted rate", `${naira(Number(e.posted_rate))}/h`, true);
        d("Agreed rate", `${naira(Number(e.rate_kobo))}/h`, true);
        r.note = amount < 0 ? "You agreed a higher rate than posted, so the difference was added to this booking's escrow." : "You agreed a lower rate than posted, so the difference came back to your wallet.";
        break;
      }
      case "withdrawal": {
        const w = await db.one(`SELECT * FROM withdrawals WHERE id=$1`, [je.ref_id]);
        if (!w) break;
        const momo = w.method === "mobile_money";
        d(momo ? "Mobile money" : "Bank", w.bank_name);
        d(momo ? "Number" : "Account", `•••••• ${String(w.account_no).slice(-4)}`, true);
        d("Account name", w.account_name);
        if (je.kind === "withdrawal") {
          r.status = w.status === "settled" ? { label: momo ? "Paid to mobile money" : "Paid to bank", tone: "ok" } : w.status === "failed" ? { label: "Failed · money returned", tone: "danger" } : { label: "Processing", tone: "pending" };
          r.note = w.status === "processing" ? "Banks usually credit within minutes. If it hasn't arrived in 24 hours, contact support with this reference." : w.failure_reason ? `The bank couldn't pay it: ${w.failure_reason}` : null;
        } else {
          d("Reason", w.failure_reason ?? "The bank couldn't complete the transfer");
        }
        break;
      }
      case "enrollment": {
        const e = await db.one(
          `SELECT e.*, p.title, b.name AS business, l.name AS learner FROM training_enrollments e JOIN training_programs p ON p.id=e.program_id
             JOIN businesses b ON b.id=p.business_id JOIN users l ON l.id=e.learner_id WHERE e.id=$1`,
          [je.ref_id],
        );
        if (!e) break;
        d("Course", e.title);
        d("Provider", e.business);
        if (je.kind === "training_payout") {
          const price = Number(e.price_kobo);
          const commission = price - amount; // what was kept when it was paid out, at that day's rate
          d("Learner", short(e.learner));
          b("Course fee", price);
          b(`Hourpay commission (${shareOf(commission, price)})`, -commission);
          b("You received", price - commission, true);
        } else if (je.kind === "training_payment") {
          r.note = "Held by Hourpay and paid to the provider only when they mark you complete. Cancel within 48 hours for a full refund.";
        } else if (e.resolution) {
          d("Reason", e.resolution);
        }
        break;
      }
      case "assessment": {
        const a = await db.one(
          `SELECT a.*, c.name AS skill, b.name AS centre FROM assessments a JOIN categories c ON c.slug=a.category LEFT JOIN businesses b ON b.id=a.center_id WHERE a.id=$1`,
          [je.ref_id],
        );
        if (!a) break;
        d("Skill", a.skill);
        d("Assessment", a.mode === "online" ? "Online test" : a.mode === "physical" ? "Practical at a centre" : "Online test + practical");
        d("Centre", a.centre);
        if (je.kind === "assessment_settled") {
          const fee = Number(a.fee_kobo) + Number(a.subsidy_kobo ?? 0); // with a free or discounted retake, Hourpay paid part
          b("Assessment fee", fee);
          b(`Hourpay share (${shareOf(fee - amount, fee)})`, -(fee - amount));
          b("Your centre's share", amount, true);
        }
        break;
      }
      default:
        if (je.kind === "funding") {
          d("Method", config.isProd ? "Bank transfer to your Hourpay account" : "Sandbox top-up (test money)");
          r.note = "Money in your wallet can fund jobs, pay for training and assessments, or be withdrawn.";
        }
    }
    return r;
  });
}
