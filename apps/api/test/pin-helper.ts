import type { Db } from "../src/db.js";
import { hashPin } from "../src/modules/pin.js";

/** The PIN every test user gets, so withdrawals and approvals in older tests keep working. */
export const TEST_PIN = "2580";
let cached: string | null = null;
export async function givePin(db: Db, userId: string) {
  cached ??= await hashPin(TEST_PIN);
  await db.query(`UPDATE users SET pin_hash=$2, pin_set_at=now() WHERE id=$1 AND pin_hash IS NULL`, [userId, cached]);
}
