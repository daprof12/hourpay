import type { FastifyInstance } from "fastify";
import { feesOf, JOB_FEES } from "../lib/fees.js";
import { z } from "zod";
import type { Db } from "../db.js";
import { config } from "../config.js";
import { ApiError, bad, forbidden } from "../lib/util.js";
import { requireUser } from "./auth.js";
import { assure } from "./liveness/policy.js";
import { balance, platform, post, userAvail } from "./ledger.js";
import { shiftAmounts } from "./work.js";
import { receiptRef } from "./receipts.js";
import { collectDebt, debtOf, payInAccount } from "./cash.js";
import { payoutProvider } from "./payments/providers.js";
import { banks, closeWithdrawal } from "./payments/routes.js";
import { requirePin } from "./pin.js";

/** Loose name match between KYC name and bank account name (word overlap, order-insensitive). */
export function namesMatch(kycName: string, accountName: string): boolean {
  const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter((w) => w.length > 1));
  const a = words(kycName);
  const b = words(accountName);
  const overlap = [...a].filter((w) => b.has(w)).length;
  return overlap >= Math.min(2, a.size, b.size) && overlap > 0;
}

export function walletRoutes(app: FastifyInstance, db: Db) {
  app.get("/v1/wallet", { preHandler: requireUser }, async (req) => {
    const id = req.user!.id;
    const available = await balance(db, "user", id, "available");
    const escrow = await db.one<{ k: number }>(
      `SELECT COALESCE(SUM(a.balance_kobo),0)::bigint AS k FROM ledger_accounts a
        WHERE a.kind='escrow' AND (
          (a.owner_type='job' AND a.owner_id IN (SELECT id::text FROM jobs WHERE hirer_id=$1)) OR
          (a.owner_type='engagement' AND a.owner_id IN (SELECT id::text FROM engagements WHERE hirer_id=$1)))`,
      [id],
    );
    const pendingShifts = await db.query(
      `SELECT s.billable_minutes, e.rate_kobo, e.pay_type, e.days, ${JOB_FEES} FROM shifts s JOIN engagements e ON e.id=s.engagement_id JOIN jobs j ON j.id=e.job_id
        WHERE e.worker_id=$1 AND s.status IN ('awaiting_approval','disputed') AND j.payment_method='wallet'`,
      [id],
    );
    const pendingKobo = pendingShifts.reduce((t, s) => t + shiftAmounts(Number(s.rate_kobo), s.billable_minutes ?? 0, s.pay_type, s.days, feesOf(s)).workerNet, 0);
    // Booked and already funded by the hirer, not worked yet: what the worker gets if every shift runs its full hours.
    const upcoming = await db.query(
      `SELECT e.rate_kobo, e.hours_per_day, e.pay_type, e.days, ${JOB_FEES} FROM shifts s JOIN engagements e ON e.id=s.engagement_id JOIN jobs j ON j.id=e.job_id
        WHERE e.worker_id=$1 AND s.status IN ('scheduled','arrived','in_progress') AND j.payment_method='wallet'`,
      [id],
    );
    const upcomingKobo = upcoming.reduce((t, s) => t + shiftAmounts(Number(s.rate_kobo), Math.round(Number(s.hours_per_day) * 60), s.pay_type, s.days, feesOf(s)).workerNet, 0);
    const entries = await db.query(
      `SELECT je.id, je.kind, je.memo, je.ref_type, je.ref_id, je.created_at, sum(p.amount_kobo)::bigint AS amount_kobo
         FROM postings p JOIN journal_entries je ON je.id=p.entry_id JOIN ledger_accounts a ON a.id=p.account_id
        WHERE a.owner_type='user' AND a.owner_id=$1 AND a.kind='available'
        GROUP BY je.id ORDER BY je.created_at DESC LIMIT 50`,
      [id],
    );
    const u = await db.one(`SELECT shield_kobo, name FROM users WHERE id=$1`, [id]);
    const pa = await db.one(`SELECT bank_code, bank_name, account_no, account_name FROM payout_accounts WHERE user_id=$1`, [id]);
    const inFlight = await db.one(`SELECT COALESCE(sum(amount_kobo),0)::bigint AS k, count(*)::int AS n FROM withdrawals WHERE user_id=$1 AND status='processing'`, [id]);
    return {
      payoutAccount: pa ? { bankCode: pa.bank_code, bankName: pa.bank_name, accountNo: pa.account_no, accountName: pa.account_name } : null,
      withdrawingKobo: Number(inFlight.k), withdrawingCount: inFlight.n,
      availableKobo: available,
      inEscrowKobo: Number(escrow?.k ?? 0),
      pendingApprovalKobo: pendingKobo,
      upcomingKobo, upcomingShifts: upcoming.length,
      shieldKobo: Number(u.shield_kobo),
      commission: await debtOf(db, id), // owed to Hourpay from cash/transfer jobs
      payIn: await payInAccount(db, id), // transfer here to add money or pay what you owe
      entries: entries.map((e) => ({
        id: e.id, kind: e.kind, memo: e.memo, ref: receiptRef(e.id), at: e.created_at, amountKobo: Number(e.amount_kobo),
      })),
    };
  });

  /**
   * Wallet activity with search and filters, newest first, 30 at a time.
   *   q       text in the memo or the receipt number (HP-1A2B3C4D); qKinds = kinds whose label matches q (the app knows the labels)
   *   kinds   only these kinds (a category), dir = in | out, from / to = YYYY-MM-DD (Lagos days, inclusive)
   *   before  cursor from the previous page
   */
  app.get("/v1/wallet/activity", { preHandler: requireUser }, async (req) => {
    const list = z.string().max(600).optional().transform((s) => (s ? s.split(",").map((k) => k.trim()).filter((k) => /^[a-z_]{2,40}$/.test(k)) : []));
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();
    const f = z.object({
      q: z.string().trim().max(60).optional(), qKinds: list, kinds: list, dir: z.enum(["in", "out"]).optional(),
      from: day, to: day, before: z.string().regex(/^[\dT:.Z+-]{20,35}~[0-9a-f-]{36}$/).optional(),
    }).parse(req.query ?? {});
    const where = [`a.owner_type='user'`, `a.owner_id=$1`, `a.kind='available'`];
    const args: unknown[] = [req.user!.id];
    const arg = (v: unknown) => { args.push(v); return `$${args.length}`; };
    // Lagos is UTC+1 all year: a Lagos day starts at 23:00 UTC the day before.
    const lagos = (d: string, plusDays = 0) => new Date(Date.parse(`${d}T00:00:00Z`) + plusDays * 86_400_000 - 3_600_000);
    if (f.from) where.push(`je.created_at >= ${arg(lagos(f.from))}`);
    if (f.to) where.push(`je.created_at < ${arg(lagos(f.to, 1))}`);
    if (f.before) { // entries posted in one transaction share a timestamp, so the id breaks ties
      const [t, id] = f.before.split("~");
      where.push(`(je.created_at, je.id) < (${arg(new Date(t))}, ${arg(id)}::uuid)`);
    }
    if (f.kinds.length) where.push(`je.kind = ANY(${arg(f.kinds)}::text[])`);
    if (f.q) {
      const ors = [`je.memo ILIKE ${arg(`%${f.q.replace(/[\\%_]/g, "\\$&")}%`)}`];
      const ref = f.q.match(/^(?:hp-?)?([0-9a-f]{4,8})$/i);
      if (ref) ors.push(`je.id::text ILIKE ${arg(`${ref[1].toLowerCase()}%`)}`);
      if (f.qKinds.length) ors.push(`je.kind = ANY(${arg(f.qKinds)}::text[])`);
      where.push(`(${ors.join(" OR ")})`);
    }
    const having = f.dir === "in" ? "HAVING sum(p.amount_kobo) > 0" : f.dir === "out" ? "HAVING sum(p.amount_kobo) < 0" : "";
    const rows = await db.query(
      `SELECT je.id, je.kind, je.memo, je.created_at, sum(p.amount_kobo)::bigint AS amount_kobo
         FROM postings p JOIN journal_entries je ON je.id=p.entry_id JOIN ledger_accounts a ON a.id=p.account_id
        WHERE ${where.join(" AND ")}
        GROUP BY je.id ${having} ORDER BY je.created_at DESC, je.id DESC LIMIT 31`,
      args,
    );
    const page = rows.slice(0, 30).map((e) => ({ id: e.id, kind: e.kind, memo: e.memo, ref: receiptRef(e.id), at: e.created_at, amountKobo: Number(e.amount_kobo) }));
    const inKobo = page.filter((e) => e.amountKobo > 0).reduce((t, e) => t + e.amountKobo, 0);
    return {
      entries: page,
      next: rows.length > 30 ? `${new Date(page[page.length - 1].at).toISOString()}~${page[page.length - 1].id}` : null,
      pageInKobo: inKobo, pageOutKobo: -page.filter((e) => e.amountKobo < 0).reduce((t, e) => t + e.amountKobo, 0),
    };
  });

  // Monthly statement of the available balance: opening, every movement, closing. ?month=YYYY-MM (default: this month).
  app.get("/v1/wallet/statement", { preHandler: requireUser }, async (req) => {
    const { month } = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() }).parse(req.query ?? {});
    const id = req.user!.id;
    const now = new Date();
    const [y, m] = month ? month.split("-").map(Number) : [now.getUTCFullYear(), now.getUTCMonth() + 1];
    // Months are Lagos time (UTC+1, no daylight saving).
    const from = new Date(Date.UTC(y, m - 1, 1) - 3_600_000);
    const to = new Date(Date.UTC(y, m, 1) - 3_600_000);
    const sumBefore = async (t: Date) => Number((await db.one(
      `SELECT COALESCE(sum(p.amount_kobo),0)::bigint AS k FROM postings p JOIN journal_entries je ON je.id=p.entry_id JOIN ledger_accounts a ON a.id=p.account_id
        WHERE a.owner_type='user' AND a.owner_id=$1 AND a.kind='available' AND je.created_at < $2`, [id, t])).k);
    const opening = await sumBefore(from);
    const rows = await db.query(
      `SELECT je.id, je.kind, je.memo, je.created_at, sum(p.amount_kobo)::bigint AS amount_kobo
         FROM postings p JOIN journal_entries je ON je.id=p.entry_id JOIN ledger_accounts a ON a.id=p.account_id
        WHERE a.owner_type='user' AND a.owner_id=$1 AND a.kind='available' AND je.created_at >= $2 AND je.created_at < $3
        GROUP BY je.id ORDER BY je.created_at`,
      [id, from, to],
    );
    let run = opening;
    const entries = rows.map((e) => {
      run += Number(e.amount_kobo);
      return { id: e.id, ref: receiptRef(e.id), kind: e.kind, memo: e.memo, at: e.created_at, amountKobo: Number(e.amount_kobo), balanceKobo: run };
    });
    const u = await db.one(`SELECT name, phone FROM users WHERE id=$1`, [id]);
    return {
      month: `${y}-${String(m).padStart(2, "0")}`, from, to, holder: { name: u.name, phone: u.phone },
      openingKobo: opening, closingKobo: run,
      inKobo: entries.filter((e) => e.amountKobo > 0).reduce((t, e) => t + e.amountKobo, 0),
      outKobo: -entries.filter((e) => e.amountKobo < 0).reduce((t, e) => t + e.amountKobo, 0),
      entries,
    };
  });

  /**
   * DEV ONLY: simulate a bank transfer into the user's virtual account.
   * Production: the PSP's signed webhook (virtual account credit) posts the same ledger entry.
   */
  app.post("/v1/wallet/dev-fund", { preHandler: requireUser }, async (req) => {
    if (config.isProd) throw forbidden("Not available");
    const { amountKobo } = z.object({ amountKobo: z.number().int().positive().max(10_000_000_00) }).parse(req.body);
    const key = `devfund:${req.user!.id}:${Date.now()}`;
    const commissionPaidKobo = await db.tx(async (q) => {
      await post(q, {
        kind: "funding", idempotencyKey: key, memo: "Bank transfer (sandbox)",
        lines: [{ account: platform("psp_clearing"), amountKobo: -amountKobo }, { account: userAvail(req.user!.id), amountKobo }],
      });
      // Money added pays off commission owed from cash/transfer jobs first (same for the PSP's top-up webhook).
      return collectDebt(q, req.user!.id, `collect:${key}`);
    });
    return { ok: true, commissionPaidKobo, availableKobo: await balance(db, "user", req.user!.id, "available") };
  });

  /**
   * Withdraw to the user's own bank account. The provider looks the account up and its name must match the
   * verified (NIN) name, so money can only go to the person's own account. The money leaves the wallet at once,
   * goes out as a provider transfer (NIP), and the provider's webhook (or the sweep) settles it, or gives it back.
   */
  app.post("/v1/wallet/withdrawals", { preHandler: requireUser }, async (req) => {
    const idem = req.headers["idempotency-key"];
    if (typeof idem !== "string" || idem.length < 8) throw bad("Idempotency-Key header is required");
    const b = z
      .object({
        amountKobo: z.number().int().min(100_00),
        bankCode: z.string().min(2).max(12).optional(),
        bankName: z.string().trim().min(2).max(60).optional(),
        accountNo: z.string().regex(/^\d{10}$/, "Account number must be 10 digits (NUBAN)"),
        accountName: z.string().trim().min(3).max(80).optional(), // sandbox only: stands in for the bank's answer
      })
      .parse(req.body);
    const u = req.user!;
    const replay = await db.one(`SELECT ref_id FROM journal_entries WHERE idempotency_key=$1`, [`wd:${u.id}:${idem}`]);
    if (replay) {
      const w = await db.one(`SELECT * FROM withdrawals WHERE id=$1`, [replay.ref_id]);
      return withdrawalView(w);
    }
    const user = await db.one(`SELECT name, kyc_level, shield_kobo FROM users WHERE id=$1`, [u.id]);
    if (user.kyc_level < 1) throw new ApiError(403, "kyc_required", "Verify your identity before withdrawing");

    const p = payoutProvider();
    const list = await banks();
    const bank = b.bankCode ? list.find((x) => x.code === b.bankCode)
      : list.find((x) => b.bankName && x.name.toLowerCase().includes(b.bankName.toLowerCase().replace(/bank$/, "").trim()));
    if (!bank && p.name !== "sandbox") throw bad("Choose your bank from the list");
    const bankCode = bank?.code ?? "000", bankName = bank?.name ?? b.bankName ?? "Bank";
    const accountName = p.name === "sandbox" ? (b.accountName ?? user.name ?? "") : (await p.resolveAccount(b.accountNo, bankCode)).accountName;
    if (!user.name || !namesMatch(user.name, accountName)) {
      throw bad(`That account is in the name "${accountName}". You can only withdraw to an account in your own verified name`);
    }
    const prior = await db.one(`SELECT count(*)::int AS n FROM withdrawals WHERE user_id=$1 AND status <> 'failed'`, [u.id]);
    // Large Transaction Shield: a fresh face check for big, first-ever or new-device withdrawals (money leaving Hourpay).
    await assure(db, u, "withdrawal", { amountKobo: b.amountKobo, shieldKobo: Number(user.shield_kobo), firstWithdrawal: prior.n === 0 });
    await requirePin(db, req);

    const w = await db.tx(async (q) => {
      const existing = await q.one(`SELECT je.ref_id FROM journal_entries je WHERE je.idempotency_key=$1`, [`wd:${u.id}:${idem}`]);
      if (existing) return q.one(`SELECT * FROM withdrawals WHERE id=$1`, [existing.ref_id]);
      const row = await q.one(
        `INSERT INTO withdrawals (user_id, amount_kobo, bank_name, bank_code, account_no, account_name, provider, reference)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'hpwd-' || replace(gen_random_uuid()::text, '-', '')) RETURNING *`,
        [u.id, b.amountKobo, bankName, bankCode, b.accountNo, accountName, p.name],
      );
      await post(q, {
        kind: "withdrawal", idempotencyKey: `wd:${u.id}:${idem}`, refType: "withdrawal", refId: row.id,
        memo: `Withdrawal to ${bankName} ••${b.accountNo.slice(-2)}`,
        lines: [{ account: userAvail(u.id), amountKobo: -b.amountKobo }, { account: platform("payout_in_transit"), amountKobo: b.amountKobo }],
      });
      await q.query(
        `INSERT INTO payout_accounts (user_id, bank_code, bank_name, account_no, account_name) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (user_id) DO UPDATE SET bank_code=$2, bank_name=$3, account_no=$4, account_name=$5, verified_at=now()`,
        [u.id, bankCode, bankName, b.accountNo, accountName]);
      return row;
    });

    if (w.status === "processing" && !w.provider_ref) {
      try {
        const t = await p.transfer({ reference: w.reference, amountKobo: Number(w.amount_kobo), bankCode, accountNo: b.accountNo, accountName, narration: "Hourpay withdrawal" });
        await db.query(`UPDATE withdrawals SET provider_ref=$2, updated_at=now() WHERE id=$1`, [w.id, t.providerRef ?? null]);
        if (t.status !== "pending") await db.tx((q) => closeWithdrawal(q, w, t.status as "success" | "failed", t.reason));
      } catch (e) {
        // The provider refused it outright: nothing left Hourpay, so the money goes straight back.
        await db.tx((q) => closeWithdrawal(q, w, "failed", (e as Error).message));
        throw new ApiError(502, "payout_failed", `${(e as Error).message}. Your money is back in your wallet`);
      }
    }
    return withdrawalView(await db.one(`SELECT * FROM withdrawals WHERE id=$1`, [w.id]));
  });

  app.get("/v1/wallet/withdrawals", { preHandler: requireUser }, async (req) =>
    (await db.query(`SELECT * FROM withdrawals WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20`, [req.user!.id])).map(withdrawalView));
}

const withdrawalView = (w: any) => ({
  id: w.id, status: w.status as "processing" | "settled" | "failed", amountKobo: Number(w.amount_kobo), bankName: w.bank_name,
  accountNo: `••••••${String(w.account_no).slice(-4)}`, accountName: w.account_name, provider: w.provider, failureReason: w.failure_reason ?? null, at: w.created_at,
});
