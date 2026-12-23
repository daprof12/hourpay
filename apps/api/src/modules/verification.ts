import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "../db.js";
import { config } from "../config.js";
import { idKindOf, requireWorkOpen } from "../lib/countries.js";
import { ApiError, bad, conflict, normalizeNgPhone, notFound, randomToken } from "../lib/util.js";
import { requireUser } from "./auth.js";
import { shortName } from "./locations.js";
import { sendSms } from "./messaging.js";
import { textUser } from "./outreach.js";
import { trustOne } from "./trust.js";
import { namesMatch } from "./wallet.js";
import { banks, readAccountNo } from "./payments/routes.js";
import { payoutProvider, SandboxProvider } from "./payments/providers.js";

/**
 * Verification levels (PRD §identity).
 *   Level 1  NIN + live face check (onboarding)                                   "Verified"
 *   Level 2  + home address + a bank account in your own name (name must match NIN) "Verified"
 *   Level 3  + two guarantors who confirm by SMS link that they know you            "Verified+"
 * A guarantor must be someone else, can only vouch once per person, and confirms with their own full name.
 * Level 2's account name comes from the bank (the payout provider's account lookup), never from what the user typed.
 * Optional later: a background check at Level 3.
 */
export const GUARANTORS_NEEDED = 2;
export const levelLabel = (l: number) => (l >= 3 ? "Verified+" : l >= 1 ? "Verified" : "Not verified");

export function verificationRoutes(app: FastifyInstance, db: Db) {
  app.get("/v1/me/verification", { preHandler: requireUser }, async (req) => {
    const id = req.user!.id;
    const u = await db.one(`SELECT kyc_level, address, bank_name, bank_account_last4, level2_at, level3_at FROM users WHERE id=$1`, [id]);
    const gs = await db.query(`SELECT * FROM guarantors WHERE user_id=$1 AND status <> 'removed' ORDER BY created_at`, [id]);
    const [asWorker, asHirer] = await Promise.all([trustOne(db, id, "worker"), trustOne(db, id, "hirer")]);
    return {
      level: u.kyc_level, label: levelLabel(u.kyc_level),
      level2: { done: u.kyc_level >= 2, at: u.level2_at, address: u.address, bank: u.bank_name ? `${u.bank_name} ••${u.bank_account_last4}` : null },
      level3: {
        done: u.kyc_level >= 3, at: u.level3_at, needed: GUARANTORS_NEEDED,
        guarantors: gs.map((g) => ({ id: g.id, name: g.name, phone: g.phone, relation: g.relation, status: g.status, decidedAt: g.decided_at })),
      },
      trust: { asWorker, asHirer },
    };
  });

  app.post("/v1/kyc/level2", { preHandler: requireUser }, async (req) => {
    await requireWorkOpen(db, req.user!.id);
    const b = z.object({
      address: z.string().trim().min(10, "Enter your full home address").max(200),
      bankCode: z.string().trim().min(2).max(12).optional(),
      bankName: z.string().trim().min(2).max(60).optional(), // older app versions sent a typed bank name
      accountNo: z.string().max(24),
      accountName: z.string().trim().min(3).max(100).optional(),
    }).parse(req.body);
    const u = await db.one(`SELECT name, kyc_level, country FROM users WHERE id=$1`, [req.user!.id]);
    if (u.kyc_level < 1) throw new ApiError(403, "kyc_required", "Verify your ID and face first");
    if (u.kyc_level >= 2) throw conflict("already", "You're already at Level 2");
    // Whose account it is, according to the bank.
    let bankName = b.bankName ?? "";
    let accountName = b.accountName ?? "";
    const bank = b.bankCode ? (await banks(u.country)).find((x) => x.code === b.bankCode) : undefined;
    b.accountNo = readAccountNo(u.country, bank, b.accountNo);
    if (b.bankCode) {
      if (!bank) throw bad("Choose your bank from the list");
      bankName = bank.name;
      const p = payoutProvider(u.country);
      accountName = p.name === "sandbox" ? (SandboxProvider.names.get(b.accountNo) ?? b.accountName ?? u.name ?? "") : (await p.resolveAccount(b.accountNo, b.bankCode)).accountName;
    } else if (config.isProd) {
      throw bad("Choose your bank from the list");
    }
    if (!bankName || !accountName) throw bad("Choose your bank and enter the account number");
    b.bankName = bankName;
    if (!u.name || !namesMatch(u.name, accountName)) {
      throw bad(`The account name doesn't match the name on your ${idKindOf(u.country).name}. Use an account in your own name`);
    }
    await db.query(
      `UPDATE users SET kyc_level=2, address=$2, bank_name=$3, bank_account_last4=$4, level2_at=now() WHERE id=$1`,
      [req.user!.id, b.address, b.bankName, b.accountNo.slice(-4)],
    );
    return { level: 2 };
  });

  app.post("/v1/kyc/guarantors", { preHandler: requireUser }, async (req, reply) => {
    await requireWorkOpen(db, req.user!.id);
    const b = z.object({
      name: z.string().trim().min(3, "Enter their full name").max(80),
      phone: z.string().trim().min(10).max(20),
      relation: z.string().trim().min(2, "How do they know you?").max(40),
    }).parse(req.body);
    const id = req.user!.id;
    const u = await db.one(`SELECT name, phone, kyc_level FROM users WHERE id=$1`, [id]);
    if (u.kyc_level < 2) throw new ApiError(403, "level2_required", "Finish Level 2 (address and bank account) first");
    const phone = normalizeNgPhone(b.phone);
    if (phone === u.phone) throw bad("A guarantor has to be someone else");
    const active = await db.one(`SELECT count(*)::int AS n FROM guarantors WHERE user_id=$1 AND status IN ('pending','confirmed')`, [id]);
    if (active.n >= GUARANTORS_NEEDED) throw conflict("enough", `You already have ${GUARANTORS_NEEDED} guarantors. Remove one to add another`);
    const token = randomToken(18);
    const g = await db.one(
      `INSERT INTO guarantors (user_id, name, phone, relation, token) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (user_id, phone) DO UPDATE SET status='pending', name=EXCLUDED.name, relation=EXCLUDED.relation, token=EXCLUDED.token, decided_at=NULL
         WHERE guarantors.status IN ('removed','declined')
       RETURNING *`,
      [id, b.name, phone, b.relation, token],
    );
    if (!g) throw conflict("duplicate", "That person is already one of your guarantors");
    await sendSms(phone, `Hourpay: ${shortName(u.name)} named you as a guarantor. If you know them, please confirm (takes 1 minute): ${config.webOrigin}/g/${token}`);
    reply.code(201);
    return { id: g.id, status: g.status };
  });

  app.delete("/v1/kyc/guarantors/:id", { preHandler: requireUser }, async (req) => {
    const r = await db.one(`UPDATE guarantors SET status='removed' WHERE id=$1 AND user_id=$2 AND status IN ('pending','declined') RETURNING id`, [(req.params as any).id, req.user!.id]);
    if (!r) throw conflict("locked", "Only guarantors who haven't confirmed yet can be removed");
    return { removed: true };
  });

  // ---- The guarantor's page: no sign-in, opened from the SMS --------------------------------------------------
  const load = async (token: string) => {
    if (!/^[\w-]{16,40}$/.test(token)) throw notFound("Link");
    const g = await db.one(`SELECT g.*, u.name AS applicant FROM guarantors g JOIN users u ON u.id=g.user_id WHERE g.token=$1`, [token]);
    if (!g || g.status === "removed") throw notFound("Link");
    return g;
  };
  app.get("/v1/public/guarantor/:token", async (req) => {
    const g = await load((req.params as any).token);
    return { applicant: shortName(g.applicant), relation: g.relation, status: g.status, name: g.name };
  });
  app.post("/v1/public/guarantor/:token", async (req) => {
    const b = z.object({ decision: z.enum(["vouch", "decline"]), fullName: z.string().trim().min(3).max(80).optional(), knownYears: z.number().int().min(0).max(80).optional() }).parse(req.body);
    const g = await load((req.params as any).token);
    if (g.status !== "pending") throw conflict("decided", "You've already answered. Thank you");
    if (b.decision === "vouch") {
      if (!b.fullName || !namesMatch(g.name, b.fullName)) throw bad("Type your full name as it was given to us");
      if (b.knownYears === undefined) throw bad("How long have you known them?");
    }
    const status = b.decision === "vouch" ? "confirmed" : "declined";
    return db.tx(async (q) => {
      await q.query(`UPDATE guarantors SET status=$2, confirmed_name=$3, known_years=$4, decided_at=now() WHERE id=$1`, [g.id, status, b.fullName ?? null, b.knownYears ?? null]);
      const u = await q.one(`SELECT phone, kyc_level FROM users WHERE id=$1 FOR UPDATE`, [g.user_id]);
      const ok = await q.one(`SELECT count(*)::int AS n FROM guarantors WHERE user_id=$1 AND status='confirmed'`, [g.user_id]);
      let upgraded = false;
      if (status === "confirmed" && ok.n >= GUARANTORS_NEEDED && u.kyc_level === 2) {
        await q.query(`UPDATE users SET kyc_level=3, level3_at=now() WHERE id=$1`, [g.user_id]);
        upgraded = true;
      }
      await textUser(q, u.phone, upgraded
        ? "Hourpay: your guarantors confirmed. You're now Verified+, and hirers will see it on your profile."
        : status === "confirmed" ? `Hourpay: ${g.name} confirmed they're your guarantor.` : `Hourpay: ${g.name} didn't confirm as your guarantor. You can ask someone else.`);
      return { status };
    });
  });
}
