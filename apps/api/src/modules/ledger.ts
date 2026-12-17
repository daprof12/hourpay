import type { Q } from "../db.js";
import { ApiError } from "../lib/util.js";

/**
 * Double-entry ledger. Every money movement is one journal entry with ≥ 2 postings summing to zero.
 * Balances are cached on ledger_accounts in the same transaction; postings are the source of truth.
 * Real money sits with the licensed custodian/PSP; this is Hourpay's sub-ledger.
 */
export type OwnerType = "user" | "job" | "engagement" | "assessment" | "enrollment" | "platform";
export type AccountKind =
  | "available" | "escrow" | "fee_revenue" | "psp_clearing" | "payout_in_transit"
  | "assessment_revenue" | "training_revenue"
  // What free and discounted retakes cost Hourpay (negative = spent).
  | "assessment_promos"
  // A centre's share taken back after its results were voided, that its wallet couldn't cover (negative = owed).
  | "clawback_due"
  // A user's commission debt from cash/transfer jobs: negative = what they owe Hourpay.
  | "commission_due";

export interface Line {
  account: { ownerType: OwnerType; ownerId: string; kind: AccountKind };
  amountKobo: number; // + credit to the account, − debit from it
}

const PLATFORM_NEGATIVE_OK = new Set<AccountKind>(["psp_clearing", "assessment_promos"]);

/**
 * Find (or open) an account without locking it: post() locks every account of an entry later, in id order, so two
 * entries touching the same accounts can't deadlock. (An upsert with DO UPDATE would lock rows in line order.)
 */
export async function accountId(q: Q, ownerType: OwnerType, ownerId: string, kind: AccountKind): Promise<string> {
  const find = () => q.one<{ id: string }>(`SELECT id FROM ledger_accounts WHERE owner_type=$1 AND owner_id=$2 AND kind=$3`, [ownerType, ownerId, kind]);
  const found = await find();
  if (found) return found.id;
  const made = await q.one<{ id: string }>(
    `INSERT INTO ledger_accounts (owner_type, owner_id, kind, allow_negative)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (owner_type, owner_id, kind) DO NOTHING
     RETURNING id`,
    [ownerType, ownerId, kind, (ownerType === "platform" && PLATFORM_NEGATIVE_OK.has(kind)) || (ownerType === "user" && (kind === "commission_due" || kind === "clawback_due"))],
  );
  return made?.id ?? (await find())!.id;
}

export async function balance(q: Q, ownerType: OwnerType, ownerId: string, kind: AccountKind): Promise<number> {
  const r = await q.one<{ balance_kobo: number }>(
    `SELECT balance_kobo FROM ledger_accounts WHERE owner_type=$1 AND owner_id=$2 AND kind=$3`,
    [ownerType, ownerId, kind],
  );
  return Number(r?.balance_kobo ?? 0);
}

/**
 * Post a balanced entry. Must be called inside a transaction (pass the tx `q`).
 * Idempotent: replaying the same key returns the original entry without moving money twice.
 */
export async function post(
  q: Q,
  entry: { kind: string; idempotencyKey: string; refType?: string; refId?: string; memo?: string; lines: Line[] },
): Promise<{ entryId: string; replayed: boolean }> {
  const lines = entry.lines.filter((l) => l.amountKobo !== 0);
  if (lines.some((l) => !Number.isSafeInteger(l.amountKobo))) throw new Error("Ledger amounts must be integer kobo");
  const sum = lines.reduce((s, l) => s + l.amountKobo, 0);
  if (sum !== 0) throw new Error(`Unbalanced journal entry (${entry.kind}): sum=${sum}`);

  const existing = await q.one<{ id: string }>(`SELECT id FROM journal_entries WHERE idempotency_key=$1`, [entry.idempotencyKey]);
  if (existing) return { entryId: existing.id, replayed: true };
  if (lines.length === 0) throw new Error("Empty journal entry");

  // Resolve accounts, then lock in a fixed order (sorted ids) to avoid deadlocks.
  // One at a time: a transaction runs on one connection, which takes one query at a time.
  const resolved: (Line & { id: string })[] = [];
  for (const l of lines) resolved.push({ ...l, id: await accountId(q, l.account.ownerType, l.account.ownerId, l.account.kind) });
  const ids = [...new Set(resolved.map((r) => r.id))].sort();
  const locked = await q.query<{ id: string; balance_kobo: number; allow_negative: boolean }>(
    `SELECT id, balance_kobo, allow_negative FROM ledger_accounts WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
    [ids],
  );
  const byId = new Map(locked.map((a) => [a.id, { ...a, balance_kobo: Number(a.balance_kobo) }]));
  const delta = new Map<string, number>();
  for (const r of resolved) delta.set(r.id, (delta.get(r.id) ?? 0) + r.amountKobo);
  for (const [id, d] of delta) {
    const a = byId.get(id)!;
    if (!a.allow_negative && a.balance_kobo + d < 0) {
      throw new ApiError(409, "insufficient_funds", "Not enough funds for this action", { shortByKobo: -(a.balance_kobo + d) });
    }
  }

  const je = await q.one<{ id: string }>(
    `INSERT INTO journal_entries (kind, ref_type, ref_id, idempotency_key, memo) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [entry.kind, entry.refType ?? null, entry.refId ?? null, entry.idempotencyKey, entry.memo ?? null],
  );
  for (const r of resolved) {
    await q.query(`INSERT INTO postings (entry_id, account_id, amount_kobo) VALUES ($1,$2,$3)`, [je!.id, r.id, r.amountKobo]);
  }
  for (const [id, d] of delta) {
    await q.query(`UPDATE ledger_accounts SET balance_kobo = balance_kobo + $2 WHERE id = $1`, [id, d]);
  }
  return { entryId: je!.id, replayed: false };
}

/** Nightly integrity check: cached balances must equal the sum of postings. Returns mismatching accounts. */
export async function verifyBalances(q: Q) {
  return q.query(
    `SELECT a.id, a.kind, a.owner_type, a.owner_id, a.balance_kobo, COALESCE(SUM(p.amount_kobo),0)::bigint AS computed
       FROM ledger_accounts a LEFT JOIN postings p ON p.account_id = a.id
      GROUP BY a.id HAVING a.balance_kobo <> COALESCE(SUM(p.amount_kobo),0)`,
  );
}

// Convenience account refs
export const userAvail = (userId: string) => ({ ownerType: "user" as const, ownerId: userId, kind: "available" as const });
export const clawbackDue = (userId: string) => ({ ownerType: "user" as const, ownerId: userId, kind: "clawback_due" as const });
export const userDebt = (userId: string) => ({ ownerType: "user" as const, ownerId: userId, kind: "commission_due" as const });
export const jobEscrow = (jobId: string) => ({ ownerType: "job" as const, ownerId: jobId, kind: "escrow" as const });
export const engEscrow = (engId: string) => ({ ownerType: "engagement" as const, ownerId: engId, kind: "escrow" as const });
export const assessmentEscrow = (id: string) => ({ ownerType: "assessment" as const, ownerId: id, kind: "escrow" as const });
export const enrollmentEscrow = (id: string) => ({ ownerType: "enrollment" as const, ownerId: id, kind: "escrow" as const });
export const platform = (kind: AccountKind) => ({ ownerType: "platform" as const, ownerId: "hourpay", kind });
