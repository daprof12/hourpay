import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { z } from "zod";
import { currencyOf, HOME, workOpen } from "../lib/countries.js";
import { amountsFor, money } from "../lib/money.js";
import { adminCountry } from "./countries.js";
import type { Db, Q } from "../db.js";
import { config } from "../config.js";
import { bps, conflict, forbidden, notFound } from "../lib/util.js";
import { feesOf, type Fees } from "../lib/fees.js";
import { requireAdmin, requireUser } from "./auth.js";
import { balance, post, userAvail, userDebt } from "./ledger.js";
import { textUser } from "./outreach.js";
import { loadShift, releaseShift, shiftAmounts } from "./work.js";
import { receiptRef } from "./receipts.js";
import { providers } from "./payments/providers.js";

/**
 * Cash and bank-transfer jobs (docs/02 §5b). The hirer pays the worker directly, day by day, so there's no escrow.
 * Hourpay's commission still applies to both sides, and each side settles its own share by bank transfer to their
 * Hourpay account (a virtual account in their name):
 *   - the hirer's 10% service fee is paid before the job goes live (transfer it in if the wallet is short);
 *   - the worker's 5% becomes commission debt when a day is settled. Any money that reaches their wallet (a transfer
 *     into their Hourpay account, or an escrow job's pay) clears it first. Past the limit (₦5,000, GH₵50) or 7 days they can't take new
 *     cash/transfer jobs until it's paid; wallet jobs stay open.
 */
/** The amounts (most for one day, most owed) differ by country: lib/money.ts. */
export const CASH = {
  debtDays: 7,
  confirmHours: 24, // after the hirer says "I've paid", the worker has this long to say they weren't
  offenderLimit: 2, // confirmed "didn't pay" reports before a hirer loses cash/transfer
};

export type PayMethod = "wallet" | "cash" | "transfer";
export const isDirect = (m?: string | null) => m === "cash" || m === "transfer";

/** One day of a cash/transfer job: what changes hands and what each side owes Hourpay. */
export function directSplit(a: { gross: number; employerFee: number; workerFee: number }) {
  return {
    hirerPaysKobo: a.gross, // handed or transferred to the worker
    prepaidFeeKobo: a.employerFee, // the hirer's 10%, already paid to Hourpay
    workerOwesKobo: a.workerFee, // the worker's 5%, settled by transfer
    workerKeepsKobo: a.gross - a.workerFee,
  };
}

/**
 * The user's own Hourpay account: a bank account in their name that credits their wallet, so anyone (with or without
 * a bank app: USSD, or cash at a POS agent) can transfer in what they owe. Money in clears commission debt first.
 * Issued by the payment provider (a dedicated virtual account) once they are Verified (Level 1), then kept. Null when
 * the provider can't issue one yet (not verified, provider not set up, or it failed: tried again next time).
 */
export async function payInAccount(q: Q, userId: string): Promise<{ bankName: string; accountNo: string; accountName: string; sandbox: boolean } | null> {
  const u = await q.one(`SELECT id, name, phone, kyc_level, country, payin_provider, payin_bank, payin_account_no, payin_account_name FROM users WHERE id=$1`, [userId]);
  if (!u) return null;
  if (u.payin_account_no) return { bankName: u.payin_bank, accountNo: u.payin_account_no, accountName: u.payin_account_name, sandbox: u.payin_provider === "sandbox" };
  if ((u.kyc_level < 1 && config.isProd) || !workOpen(u.country)) return null;
  const p = providers(u.country).find((x) => x.createPayInAccount);
  if (!p) return null;
  const parts = String(u.name ?? "Hourpay Customer").trim().split(/\s+/);
  try {
    const a = await p.createPayInAccount!({
      email: `u${u.id.replace(/-/g, "").slice(0, 12)}@${config.payments.customerEmailDomain}`, // never the user's real details
      firstName: parts[0], lastName: parts.length > 1 ? parts[parts.length - 1] : parts[0], phone: u.phone,
    });
    if (!a.accountNo) return null;
    await q.query(
      `UPDATE users SET payin_provider=$2, payin_bank=$3, payin_account_no=$4, payin_account_name=$5, payin_customer_ref=$6 WHERE id=$1 AND payin_account_no IS NULL`,
      [userId, p.name, a.bankName, a.accountNo, a.accountName, a.customerRef]);
    return { bankName: a.bankName, accountNo: a.accountNo, accountName: a.accountName, sandbox: p.name === "sandbox" };
  } catch (e) {
    console.error(`[payin] couldn't issue an account for ${userId}: ${(e as Error).message}`);
    return null;
  }
}

/** What the hirer puts into the app for one worker's whole booking. */
export function inAppKobo(grossKobo: number, method: string, fees: Fees = feesOf()) {
  const fee = bps(grossKobo, fees.employerBps);
  return isDirect(method) ? fee : grossKobo + fee;
}

export async function debtOf(q: Q, userId: string) {
  const owed = -(await balance(q, "user", userId, "commission_due"));
  const u = await q.one(`SELECT debt_since, accepts_cash, country FROM users WHERE id=$1`, [userId]);
  const limitKobo = amountsFor(u?.country).debtLimitKobo;
  const since = owed > 0 ? u?.debt_since ?? null : null;
  const dueBy = since ? new Date(new Date(since).getTime() + CASH.debtDays * 86_400_000) : null;
  const overLimit = owed >= limitKobo;
  const overdue = !!dueBy && dueBy.getTime() < Date.now();
  return {
    owedKobo: Math.max(0, owed), since, dueBy, limitKobo, country: u?.country as string, acceptsCash: !!u?.accepts_cash,
    blocked: overLimit || overdue, reason: overLimit ? "limit" : overdue ? "overdue" : null,
  };
}

/** The worker can take a cash/transfer job: opted in and not past the debt limit. */
export async function requireDirectOk(q: Q, workerId: string, forHirer = false) {
  const d = await debtOf(q, workerId);
  if (!d.acceptsCash) {
    throw conflict("cash_opt_in", forHirer ? "This worker doesn't take cash or transfer jobs" : "Turn on cash and transfer jobs in My Profile → Payments first", {});
  }
  if (d.blocked) {
    throw conflict("commission_due", forHirer
      ? "This worker can't take cash or transfer jobs right now"
      : `Pay the ${money(d.owedKobo, d.country)} you owe Hourpay first. Wallet jobs are still open to you`, { owedKobo: d.owedKobo });
  }
}

/** A worker's debt went up: start the 7-day clock if it isn't running. */
export async function markDebt(q: Q, userId: string) {
  await q.query(`UPDATE users SET debt_since = COALESCE(debt_since, now()) WHERE id=$1`, [userId]);
}

/** Take what a user owes from their wallet balance (all of it, or as much as there is). Returns the amount taken. */
export async function collectDebt(q: Q, userId: string, key: string) {
  const owed = -(await balance(q, "user", userId, "commission_due"));
  if (owed <= 0) return 0;
  const take = Math.min(owed, await balance(q, "user", userId, "available"));
  if (take <= 0) return 0;
  await post(q, {
    kind: "commission_payment", idempotencyKey: key, refType: "user", refId: userId, memo: "Commission on cash/transfer jobs",
    lines: [{ account: userAvail(userId), amountKobo: -take }, { account: userDebt(userId), amountKobo: take }],
  });
  if (take === owed) await q.query(`UPDATE users SET debt_since=NULL WHERE id=$1`, [userId]);
  return take;
}

/** Hirers who didn't pay workers lose cash/transfer. "Paid workers on time X of Y" is shown on their jobs. */
export async function cashRecordFor(q: Q, ids: string[]) {
  const out = new Map<string, { paid: number; of: number; unpaid: number; blocked: boolean }>();
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return out;
  const rows = await q.query(
    `SELECT e.hirer_id,
            count(*) FILTER (WHERE s.status='approved' AND s.pay_problem_at IS NULL)::int AS paid,
            count(*) FILTER (WHERE s.status='approved' OR s.pay_problem_upheld)::int AS of,
            count(*) FILTER (WHERE s.pay_problem_upheld)::int AS unpaid
       FROM shifts s JOIN engagements e ON e.id=s.engagement_id JOIN jobs j ON j.id=e.job_id
      WHERE j.payment_method <> 'wallet' AND e.hirer_id = ANY($1::uuid[]) GROUP BY e.hirer_id`,
    [uniq],
  );
  for (const r of rows) out.set(r.hirer_id, { paid: r.paid, of: r.of, unpaid: r.unpaid, blocked: r.unpaid >= CASH.offenderLimit });
  return out;
}

export function cashRoutes(app: FastifyInstance, db: Db) {
  const direct = async (id: string) => {
    const s = await loadShift(db, id);
    if (!isDirect(s.payment_method)) throw conflict("not_cash", "This day is paid through the Hourpay wallet");
    return s;
  };
  const due = (s: any) => directSplit(shiftAmounts(Number(s.rate_kobo), s.billable_minutes ?? 0, s.pay_type, s.eng_days, feesOf(s)));

  // Hirer: "I've paid". The worker has 24 hours to say they weren't; after that the day closes as paid.
  app.post("/v1/shifts/:id/paid", { preHandler: requireUser }, async (req) => {
    const s = await direct((req.params as any).id);
    if (s.hirer_id !== req.user!.id) throw forbidden();
    if (s.status !== "awaiting_approval") throw conflict("bad_state", `This day is ${s.status.replace(/_/g, " ")}`);
    const autoAt = new Date(Date.now() + CASH.confirmHours * 3_600_000);
    await db.query(`UPDATE shifts SET hirer_paid_at = COALESCE(hirer_paid_at, now()), auto_approve_at=$2 WHERE id=$1`, [s.id, autoAt]);
    const w = await db.one(`SELECT phone FROM users WHERE id=$1`, [s.worker_id]);
    await textUser(db, w.phone, `Hourpay: your hirer says they've paid you ${money(due(s).hirerPaysKobo, s.country)} for day ${s.day_index + 1} of "${s.title}". Open Hourpay and tap "I received it", or "I wasn't paid" within ${CASH.confirmHours} hours.`);
    return { status: "awaiting_approval", hirerPaidAt: new Date(), autoConfirmAt: autoAt, due: due(s) };
  });

  // Worker: "I received it". Closes the day and adds Hourpay's commission to what the worker owes.
  app.post("/v1/shifts/:id/received", { preHandler: requireUser }, async (req) => {
    const s = await direct((req.params as any).id);
    if (s.worker_id !== req.user!.id) throw forbidden();
    if (s.status === "approved") return { status: "approved", due: due(s), commission: await debtOf(db, s.worker_id) };
    // A worker who reported "not paid" and then got paid can close it themselves, unless support already decided.
    const reopen = s.status === "disputed" && s.pay_problem_at && s.pay_problem_upheld === null;
    if (s.status !== "awaiting_approval" && !reopen) throw conflict("bad_state", `This day is ${s.status.replace(/_/g, " ")}`);
    await db.tx(async (q) => {
      if (reopen) await q.query(`UPDATE shifts SET status='awaiting_approval', pay_problem_upheld=false WHERE id=$1`, [s.id]);
      await releaseShift(q, s.id, `worker:${s.worker_id}`);
    });
    return { status: "approved", due: due(s), commission: await debtOf(db, s.worker_id) };
  });

  // Worker: "I wasn't paid". The day goes to support; a confirmed report counts against the hirer.
  app.post("/v1/shifts/:id/not-paid", { preHandler: requireUser }, async (req) => {
    const { note } = z.object({ note: z.string().trim().max(300).optional() }).parse(req.body ?? {});
    const s = await direct((req.params as any).id);
    if (s.worker_id !== req.user!.id) throw forbidden();
    if (s.status !== "awaiting_approval") throw conflict("bad_state", `This day is ${s.status.replace(/_/g, " ")}`);
    const reason = `Not paid${note ? `: ${note}` : ""}`;
    await db.tx(async (q) => {
      await q.query(`UPDATE shifts SET status='disputed', auto_approve_at=NULL, pay_problem_at=now(), pay_problem_note=$2 WHERE id=$1`, [s.id, note ?? null]);
      await q.query(`INSERT INTO audit_log (actor_id, action, target, detail) VALUES ($1,'shift.dispute',$2,$3)`, [s.worker_id, s.id, JSON.stringify({ reason, payProblem: true })]);
    });
    const h = await db.one(`SELECT phone FROM users WHERE id=$1`, [s.hirer_id]);
    await textUser(db, h.phone, `Hourpay: your worker says they haven't been paid ${money(due(s).hirerPaysKobo, s.country)} for day ${s.day_index + 1} of "${s.title}". Please pay them now. Support will contact you within 4 hours.`);
    return { status: "disputed", message: "Support will contact you and the hirer within 4 hours. If they pay you before then, tap \"I received it\"." };
  });

  app.put("/v1/me/payment-prefs", { preHandler: requireUser }, async (req) => {
    const { acceptsCash } = z.object({ acceptsCash: z.boolean() }).parse(req.body);
    await db.query(`UPDATE users SET accepts_cash=$2 WHERE id=$1`, [req.user!.id, acceptsCash]);
    return debtOf(db, req.user!.id);
  });

  // What the worker owes Hourpay from cash/transfer jobs, and how it was built up and paid off.
  app.get("/v1/me/commission", { preHandler: requireUser }, async (req) => {
    const id = req.user!.id;
    const entries = await db.query(
      `SELECT je.id, je.kind, je.memo, je.created_at, p.amount_kobo
         FROM postings p JOIN journal_entries je ON je.id=p.entry_id JOIN ledger_accounts a ON a.id=p.account_id
        WHERE a.owner_type='user' AND a.owner_id=$1 AND a.kind='commission_due' ORDER BY je.created_at DESC LIMIT 50`,
      [id],
    );
    const u = await db.one(`SELECT name FROM users WHERE id=$1`, [id]);
    return {
      ...(await debtOf(db, id)), availableKobo: await balance(db, "user", id, "available"), payIn: await payInAccount(db, id),
      entries: entries.map((e) => ({ id: e.id, ref: receiptRef(e.id), kind: e.kind, memo: e.memo, at: e.created_at, amountKobo: -Number(e.amount_kobo) })),
    };
  });

  // Pay it off from the wallet. Money added by transfer, USSD or at a POS agent pays it off automatically.
  app.post("/v1/me/commission/pay", { preHandler: requireUser }, async (req) => {
    const id = req.user!.id;
    const before = await debtOf(db, id);
    if (before.owedKobo === 0) return { paidKobo: 0, ...before };
    const paid = await db.tx((q) => collectDebt(q, id, `collect:manual:${id}:${Date.now()}`));
    if (paid === 0) throw conflict("insufficient_funds", await payInAccount(db, id) ? "Transfer what you owe to your Hourpay account. It's paid off as soon as it arrives" : "Add what you owe to your wallet. It's paid off as soon as it arrives", { shortByKobo: before.owedKobo });
    return { paidKobo: paid, ...(await debtOf(db, id)) };
  });

  app.get("/v1/admin/commission-debts", { preHandler: requireAdmin }, async (req) => {
    const country = adminCountry(req.query), moneyCountry = country ?? HOME; // the total is in one currency
    const rows = await db.query(
      `SELECT u.id, u.name, u.phone, u.country, u.debt_since, -a.balance_kobo AS owed
         FROM ledger_accounts a JOIN users u ON u.id::text=a.owner_id
        WHERE a.owner_type='user' AND a.kind='commission_due' AND a.balance_kobo < 0 AND ($1::text IS NULL OR u.country=$1) ORDER BY a.balance_kobo ASC LIMIT 200`, [country],
    );
    const total = await db.one(`SELECT COALESCE(-sum(balance_kobo),0)::bigint AS k FROM ledger_accounts WHERE owner_type='user' AND kind='commission_due' AND currency=$1`, [currencyOf(moneyCountry)]);
    return {
      totalKobo: Number(total.k), moneyCountry, limitKobo: amountsFor(moneyCountry).debtLimitKobo, days: CASH.debtDays,
      users: rows.map((r) => {
        const dueBy = r.debt_since ? new Date(new Date(r.debt_since).getTime() + CASH.debtDays * 86_400_000) : null;
        return { id: r.id, name: r.name, phone: r.phone, country: r.country, owedKobo: Number(r.owed), since: r.debt_since, dueBy,
          blocked: Number(r.owed) >= amountsFor(r.country).debtLimitKobo || (!!dueBy && dueBy.getTime() < Date.now()) };
      }),
    };
  });
}
