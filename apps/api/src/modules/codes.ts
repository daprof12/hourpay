import { z } from "zod";
import type { Q } from "../db.js";
import { config } from "../config.js";
import { ApiError, randomDigits, sha256 } from "../lib/util.js";
import { sendSms, sendWhatsAppCode } from "./messaging.js";

/**
 * Sign-in and PIN reset codes, by SMS or WhatsApp (the person chooses). Whichever they choose, the other one is the
 * backup: straight away when the send is refused, or from the WhatsApp webhook when Meta reports it wasn't delivered.
 */
export type CodeChannel = "sms" | "whatsapp";
export type CodeKind = "login" | "pin";
export const codeChannel = z.enum(["sms", "whatsapp"]).default("sms");

/** Whether codes can go on WhatsApp: connected (or dev, where messages are logged) and not turned off. */
export const whatsappCodesOn = () =>
  config.whatsapp.codes && (!config.isProd || !!(config.whatsapp.token && config.whatsapp.phoneNumberId));

const SMS: Record<CodeKind, (code: string) => string> = {
  login: (c) => `Your Hourpay code is ${c}. It expires in 5 minutes. Never share it with anyone.`,
  pin: (c) => `Your Hourpay PIN reset code is ${c}. It expires in 10 minutes. Hourpay staff will never ask for it.`,
};

export const codeHash = (kind: CodeKind, o: { phone: string; userId?: string }, code: string) =>
  sha256(kind === "login" ? `${o.phone}:${code}` : `pin:${o.userId}:${code}`);

/** Sends the code and says how it went. Null: neither way worked. */
export async function sendCode(
  q: Pick<Q, "query">, o: { kind: CodeKind; phone: string; userId?: string; code: string; channel: CodeChannel },
): Promise<CodeChannel | null> {
  const viaWhatsApp = async () => {
    if (!whatsappCodesOn()) return false;
    const r = await sendWhatsAppCode(o.phone.replace(/\D/g, ""), o.code);
    if (r.delivery === "failed") return false;
    if (r.id) {
      await q.query(`INSERT INTO code_messages (wa_message_id, kind, phone, user_id, code_hash) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [r.id, o.kind, o.phone, o.userId ?? null, codeHash(o.kind, o, o.code)]);
    }
    return true;
  };
  const viaSms = async () => (await sendSms(o.phone, SMS[o.kind](o.code))) !== "failed";
  const ways: [CodeChannel, () => Promise<boolean>][] = [["sms", viaSms], ["whatsapp", viaWhatsApp]];
  if (o.channel === "whatsapp") ways.reverse();
  for (const [channel, send] of ways) if (await send()) return channel;
  return null;
}

export const codeNotSent = () => new ApiError(503, "otp_not_sent", "We couldn't send your code just now. Please try again");

/**
 * Meta reported a WhatsApp code as not delivered (often: the number isn't on WhatsApp). Only the hash is kept, so a
 * new code replaces it and goes by SMS, once, and only if that code is still the current, unexpired one. Wrong tries
 * already used still count.
 */
export async function codeDeliveryFailed(q: Pick<Q, "one" | "query">, waMessageId: string): Promise<boolean> {
  const m = await q.one(`DELETE FROM code_messages WHERE wa_message_id=$1 RETURNING kind, phone, user_id, code_hash`, [waMessageId]);
  if (!m) return false;
  const kind = m.kind as CodeKind;
  const code = randomDigits(6);
  const hash = codeHash(kind, { phone: m.phone, userId: m.user_id }, code);
  const current = kind === "login"
    ? await q.one(`UPDATE otps SET code_hash=$2, expires_at=now() + interval '5 minutes' WHERE phone=$1 AND code_hash=$3 AND expires_at > now() RETURNING phone`,
        [m.phone, hash, m.code_hash])
    : await q.one(`UPDATE users SET pin_reset_hash=$2, pin_reset_expires=now() + interval '10 minutes' WHERE id=$1 AND pin_reset_hash=$3 AND pin_reset_expires > now() RETURNING id`,
        [m.user_id, hash, m.code_hash]);
  if (current) await sendSms(m.phone, SMS[kind](code));
  return true;
}
