import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { countryOf, requireWorkOpen } from "../../lib/countries.js";
import { amountsFor, money } from "../../lib/money.js";
import type { Db, Q } from "../../db.js";
import { config } from "../../config.js";
import { bad, conflict, forbidden, notFound } from "../../lib/util.js";
import { requireUser } from "../auth.js";
import { balance, platform, post, userAvail } from "../ledger.js";
import { collectDebt } from "../cash.js";
import { namesMatch } from "../wallet.js";
import { payoutProvider, provider, providers, type Bank, type PayStatus } from "./providers.js";

const LABEL: Record<string, string> = { paystack: "Paystack", flutterwave: "Flutterwave", sandbox: "Sandbox" };

/** Only paths inside the app, never another site. */
const safePath = (p?: string | null) => (p && /^\/(?!\/)[\w\-/?=&.%]*$/.test(p) ? p : "/wallet");

/**
 * Credit a deposit once the provider confirms it. Safe to call from the return page, the webhook and the sweep at
 * the same time: the status flip and the ledger entry share one transaction and one idempotency key.
 */
export async function finalizeDeposit(db: Db, reference: string) {
  const d = await db.one(`SELECT * FROM deposits WHERE reference=$1`, [reference]);
  if (!d) throw notFound("Payment");
  if (d.status !== "pending") return d;
  const v = await provider(d.provider, d.country).verifyDeposit(reference);
  if (v.status === "pending") return d;
  if (v.status === "failed") {
    return db.one(`UPDATE deposits SET status='failed', completed_at=now() WHERE id=$1 AND status='pending' RETURNING *`, [d.id]) ?? d;
  }
  const amount = v.amountKobo < 0 ? Number(d.amount_kobo) : v.amountKobo; // sandbox echoes what was asked
  if (amount <= 0) throw conflict("bad_amount", "The provider reported no amount for this payment");
  return db.tx(async (q) => {
    const row = await q.one(
      `UPDATE deposits SET status='success', credited_kobo=$2, provider_ref=$3, channel=$4, completed_at=now() WHERE id=$1 AND status='pending' RETURNING *`,
      [d.id, amount, v.providerRef ?? null, v.channel ?? null]);
    if (!row) return q.one(`SELECT * FROM deposits WHERE id=$1`, [d.id]); // someone else finished it first
    await post(q, {
      kind: "funding", idempotencyKey: `deposit:${reference}`, refType: "deposit", refId: d.id,
      memo: `${channelLabel(v.channel)} via ${LABEL[d.provider] ?? d.provider}`,
      lines: [{ account: platform("psp_clearing"), amountKobo: -amount }, { account: userAvail(d.user_id), amountKobo: amount }],
    });
    // Money added pays off commission owed from cash/transfer jobs first.
    await collectDebt(q, d.user_id, `collect:deposit:${reference}`);
    return row;
  });
}
/**
 * Money transferred into a user's pay-in account. Checked with the provider first (amount and status), recorded as a
 * deposit with the provider's reference (so a repeated webhook does nothing), then credited like any deposit.
 */
export async function creditPayIn(db: Db, providerName: string, reference: string, customerRef: string) {
  const u = await db.one(`SELECT id FROM users WHERE payin_customer_ref=$1 AND payin_provider=$2`, [customerRef, providerName]);
  if (!u) { console.error(`[payin] no user for ${providerName} customer ${customerRef} (ref ${reference})`); return null; }
  const v = await provider(providerName).verifyDeposit(reference);
  if (v.status !== "success" || v.amountKobo <= 0) return null;
  await db.query(
    `INSERT INTO deposits (user_id, provider, reference, amount_kobo, return_path, purpose, source) VALUES ($1,$2,$3,$4,'/wallet','pay-in transfer','payin')
     ON CONFLICT (reference) DO NOTHING`, [u.id, providerName, reference, v.amountKobo]);
  return finalizeDeposit(db, reference);
}
const channelLabel = (c?: string | null) =>
  c === "bank_transfer" || c === "banktransfer" ? "Bank transfer" : c === "mobile_money" ? "Mobile money" : c === "ussd" ? "USSD" : c === "card" ? "Card" : c === "bank" ? "Bank account" : "Money added";

/** Money out: mark settled, or give it back to the wallet. Idempotent per withdrawal. */
export async function closeWithdrawal(q: Q, w: any, status: Exclude<PayStatus, "pending">, reason?: string) {
  const amt = Number(w.amount_kobo);
  const moved = await q.one(`UPDATE withdrawals SET status=$2, failure_reason=$3, updated_at=now() WHERE id=$1 AND status='processing' RETURNING id`,
    [w.id, status === "success" ? "settled" : "failed", status === "failed" ? reason ?? "The bank couldn't complete it" : null]);
  if (!moved) return;
  if (status === "success") {
    await post(q, {
      country: w.country, kind: "payout_settled", idempotencyKey: `wd-settle:${w.id}`, refType: "withdrawal", refId: w.id,
      lines: [{ account: platform("payout_in_transit"), amountKobo: -amt }, { account: platform("psp_clearing"), amountKobo: amt }],
    });
  } else {
    await post(q, {
      kind: "payout_reversed", idempotencyKey: `wd-fail:${w.id}`, refType: "withdrawal", refId: w.id, memo: "Withdrawal failed: money returned",
      lines: [{ account: platform("payout_in_transit"), amountKobo: -amt }, { account: userAvail(w.user_id), amountKobo: amt }],
    });
  }
}

const bankCache = new Map<string, { at: number; provider: string; banks: Bank[] }>();
/** Where money can be paid out in a country: its banks and, in Ghana, its mobile money networks. */
export async function banks(country: string): Promise<Bank[]> {
  const p = payoutProvider(country), had = bankCache.get(country);
  if (had && had.provider === p.name && Date.now() - had.at < 6 * 3_600_000) return had.banks;
  const wallet = (b: Bank) => (b.type === "mobile_money" ? 0 : 1); // mobile money first: most people in Ghana use it
  const list = (await p.listBanks()).sort((a, b) => wallet(a) - wallet(b) || a.name.localeCompare(b.name));
  bankCache.set(country, { at: Date.now(), provider: p.name, banks: list });
  return list;
}
/** The account number a payout goes to, checked for its country and kind. Mobile money: the wallet's phone number. */
export function readAccountNo(country: string, bank: Bank | undefined, input: string): string {
  const no = input.replace(/[\s-]/g, "");
  if (country !== "GH") {
    if (!/^\d{10}$/.test(no)) throw bad("Account number must be 10 digits (NUBAN)");
    return no;
  }
  if (bank?.type === "mobile_money") {
    const local = no.replace(/^(\+?233|0)/, "");
    if (!/^[25]\d{8}$/.test(local)) throw bad("Enter the mobile money number, e.g. 024 123 4567");
    return `0${local}`;
  }
  if (!/^\d{8,16}$/.test(no)) throw bad("Enter your bank account number, digits only");
  return no;
}

/** Sweep: ask the provider about deposits and payouts nobody heard back on (missed webhooks, closed tabs). */
export async function reconcilePayments(db: Db) {
  const stale = await db.query(
    `SELECT reference FROM deposits WHERE status='pending' AND created_at < now() - interval '2 minutes' AND created_at > now() - interval '2 days' LIMIT 50`);
  for (const d of stale) {
    try { await finalizeDeposit(db, d.reference); } catch (e) { console.error(`[payments] deposit ${d.reference}`, (e as Error).message); }
  }
  // Older than 2 days and still not paid: the customer never finished checkout.
  await db.query(`UPDATE deposits SET status='failed', completed_at=now() WHERE status='pending' AND created_at < now() - interval '2 days'`);
  const out = await db.query(
    `SELECT * FROM withdrawals WHERE status='processing' AND reference IS NOT NULL AND created_at < now() - interval '2 minutes' LIMIT 50`);
  for (const w of out) {
    try {
      const v = await provider(w.provider, w.country).verifyTransfer(w.reference);
      if (v.status !== "pending") await db.tx((q) => closeWithdrawal(q, w, v.status as "success" | "failed", v.reason));
    } catch (e) { console.error(`[payments] payout ${w.reference}`, (e as Error).message); }
  }
}

export function paymentRoutes(app: FastifyInstance, db: Db) {
  app.get("/v1/payments/options", { preHandler: requireUser }, async (req) => {
    const country = await countryOf(db, req.user!.id), all = providers(country);
    return { providers: all.map((p) => ({ name: p.name, label: LABEL[p.name] })), sandbox: all.some((p) => p.name === "sandbox"), payout: all.length ? payoutProvider(country).name : null };
  });

  // Start adding money: the provider's checkout takes bank transfer, USSD or card, then sends the user back.
  app.post("/v1/wallet/deposits", { preHandler: requireUser }, async (req) => {
    const country = await requireWorkOpen(db, req.user!.id), limits = amountsFor(country); // withdrawing is never blocked
    const b = z.object({
      amountKobo: z.number().int()
        .min(limits.minDepositKobo, `Add at least ${money(limits.minDepositKobo, country)}`).max(limits.maxDepositKobo, `Add at most ${money(limits.maxDepositKobo, country)} at a time`),
      provider: z.enum(["paystack", "flutterwave", "sandbox"]).optional(),
      returnTo: z.string().max(200).optional(),
      purpose: z.string().max(60).optional(),
    }).parse(req.body);
    const u = await db.one(`SELECT id, phone, name, status FROM users WHERE id=$1`, [req.user!.id]);
    if (u.status === "suspended") throw forbidden("This account is suspended");
    const p = provider(b.provider, country);
    const reference = `hpdep-${randomUUID()}`;
    await db.query(
      `INSERT INTO deposits (user_id, provider, reference, amount_kobo, return_path, purpose, country) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [u.id, p.name, reference, b.amountKobo, safePath(b.returnTo), b.purpose ?? null, country]);
    try {
      const r = await p.initDeposit({
        reference, amountKobo: b.amountKobo, phone: u.phone, name: u.name,
        email: `u${u.id.replace(/-/g, "").slice(0, 12)}@${config.payments.customerEmailDomain}`, // never the user's real details
        callbackUrl: `${config.payments.appUrl}/wallet/added`,
      });
      return { reference, provider: p.name, checkoutUrl: r.checkoutUrl, amountKobo: b.amountKobo };
    } catch (e) {
      await db.query(`UPDATE deposits SET status='failed', completed_at=now() WHERE reference=$1`, [reference]);
      throw e;
    }
  });

  // The return page (and "I've paid" buttons) ask us to check; we ask the provider.
  app.post("/v1/wallet/deposits/:reference/verify", { preHandler: requireUser }, async (req) => {
    const ref = (req.params as any).reference as string;
    const d = await db.one(`SELECT user_id FROM deposits WHERE reference=$1`, [ref]);
    if (!d) throw notFound("Payment");
    if (d.user_id !== req.user!.id) throw forbidden();
    const r = await finalizeDeposit(db, ref);
    return {
      reference: ref, status: r.status, amountKobo: Number(r.amount_kobo), creditedKobo: r.credited_kobo == null ? null : Number(r.credited_kobo),
      returnTo: r.return_path ?? "/wallet", availableKobo: await balance(db, "user", req.user!.id, "available"),
    };
  });

  app.get("/v1/wallet/banks", { preHandler: requireUser }, async (req) => banks(await countryOf(db, req.user!.id)));

  // Look the account up with the provider so the user sees the real name before sending money there.
  app.post("/v1/wallet/resolve-account", { preHandler: requireUser }, async (req) => {
    const b = z.object({ bankCode: z.string().min(2).max(12), accountNo: z.string().max(24) }).parse(req.body);
    const country = await countryOf(db, req.user!.id), p = payoutProvider(country);
    b.accountNo = readAccountNo(country, (await banks(country)).find((x) => x.code === b.bankCode), b.accountNo);
    const u = await db.one(`SELECT name FROM users WHERE id=$1`, [req.user!.id]);
    const r = p.name === "sandbox" ? { accountName: u.name ?? "Test Account" } : await p.resolveAccount(b.accountNo, b.bankCode);
    return { accountName: r.accountName, matchesYou: !!u.name && namesMatch(u.name, r.accountName) };
  });

  // Provider webhooks. Signed; anything we can't verify is refused. Always re-checked with the provider before money moves.
  // Each country's account signs with its own key and only touches that country's payments.
  for (const [name, country, path] of [["paystack", "NG", "paystack"], ["flutterwave", "NG", "flutterwave"], ["paystack", "GH", "paystack/gh"]] as const) {
    app.post(`/v1/webhooks/${path}`, async (req, reply) => {
      const p = providers(country).find((x) => x.name === name);
      if (!p) return reply.code(404).send({ ok: false });
      const ev = p.parseWebhook(req.headers as Record<string, unknown>, req.rawBody ?? JSON.stringify(req.body ?? {}));
      if (ev.type === "payin" && ev.reference) {
        if (country === "NG") await creditPayIn(db, p.name, ev.reference, ev.customerRef); // Ghana has no pay-in accounts yet
      } else if (ev.type === "deposit" && ev.reference) {
        const d = await db.one(`SELECT reference FROM deposits WHERE reference=$1 AND country=$2`, [ev.reference, country]);
        if (d) await finalizeDeposit(db, ev.reference);
      } else if (ev.type === "transfer" && ev.reference && ev.status !== "pending") {
        const w = await db.one(`SELECT * FROM withdrawals WHERE reference=$1 AND country=$2`, [ev.reference, country]);
        if (w) await db.tx((q) => closeWithdrawal(q, w, ev.status as "success" | "failed", ev.reason));
      }
      return { ok: true };
    });
  }

  // Wallet history for money added (shows pending ones too, so a slow transfer doesn't look lost).
  app.get("/v1/wallet/deposits", { preHandler: requireUser }, async (req) =>
    (await db.query(`SELECT reference, provider, amount_kobo, credited_kobo, status, channel, created_at FROM deposits WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20`, [req.user!.id]))
      .map((d) => ({ reference: d.reference, provider: d.provider, amountKobo: Number(d.amount_kobo), creditedKobo: d.credited_kobo == null ? null : Number(d.credited_kobo), status: d.status, channel: d.channel, at: d.created_at })));
}
