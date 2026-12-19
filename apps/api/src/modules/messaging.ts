import { config } from "../config.js";

/**
 * Outbound messaging adapters. In dev (no provider credentials) messages are logged, not sent.
 * Production: SMS via an aggregator (Termii / Africa's Talking) with failover; WhatsApp via Meta Cloud API.
 */
export const outbox: { channel: string; to: string; body: string; at: string }[] = []; // dev/test inspection

// ---------------------------------------------------------------------------------------------------------- SMS
// Sign-in codes, job alerts, bookings and safety texts. Termii first, Africa's Talking as the failover (or only one
// of them). Each is tried in turn until one accepts the message.
//   Termii             TERMII_API_KEY, TERMII_BASE_URL (shown on your Termii dashboard), TERMII_SENDER_ID (approved
//                      sender name, e.g. "Hourpay"), TERMII_CHANNEL (default "dnd": reaches DND numbers; must be
//                      activated on the account; Termii says not to send codes on "generic")
//   Africa's Talking  AT_SMS_API_KEY + AT_USERNAME (default: the voice ones), AT_SMS_SENDER_ID (optional short code
//                      or sender name). Username "sandbox" uses their sandbox.
type SmsResult = { ok: true; id?: string } | { ok: false; error: string };
let smsFetch: typeof fetch = (...a) => fetch(...a);
/** Tests only: replace the network call. */
export function setSmsFetch(f: typeof fetch | null) { smsFetch = f ?? ((...a) => fetch(...a)); }

const termiiReady = () => !!(process.env.TERMII_API_KEY && process.env.TERMII_BASE_URL);
const atKey = () => process.env.AT_SMS_API_KEY ?? process.env.VOICE_PROVIDER_KEY ?? "";
const atUser = () => process.env.AT_USERNAME ?? process.env.VOICE_USERNAME ?? "";
const atReady = () => !!(atKey() && atUser());
/** The SMS providers set up, in the order they are tried. */
export function smsProviders(): ("termii" | "africastalking")[] {
  const order = (process.env.SMS_PROVIDER_ORDER ?? "termii,africastalking").split(",").map((s) => s.trim());
  return order.filter((p): p is "termii" | "africastalking" => (p === "termii" && termiiReady()) || (p === "africastalking" && atReady()));
}

async function sendTermii(to: string, body: string): Promise<SmsResult> {
  const base = process.env.TERMII_BASE_URL!.replace(/\/+$/, "");
  const res = await smsFetch(`${base}/api/sms/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      api_key: process.env.TERMII_API_KEY, to: to.replace(/\D/g, ""), from: process.env.TERMII_SENDER_ID ?? "Hourpay",
      sms: body, type: "plain", channel: process.env.TERMII_CHANNEL ?? "dnd",
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => null)) as { code?: string; message?: string; message_id?: string } | null;
  if (res.ok && data?.code === "ok") return { ok: true, id: data.message_id };
  return { ok: false, error: `termii ${res.status}: ${data?.message ?? "no response"}` };
}

async function sendAfricasTalking(to: string, body: string): Promise<SmsResult> {
  const username = atUser();
  const url = username === "sandbox" ? "https://api.sandbox.africastalking.com/version1/messaging" : "https://api.africastalking.com/version1/messaging";
  const form = new URLSearchParams({ username, to: to.startsWith("+") ? to : `+${to.replace(/\D/g, "")}`, message: body });
  if (process.env.AT_SMS_SENDER_ID) form.set("from", process.env.AT_SMS_SENDER_ID);
  const res = await smsFetch(url, {
    method: "POST",
    headers: { apiKey: atKey(), Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await res.json().catch(() => null)) as { SMSMessageData?: { Message?: string; Recipients?: { status?: string; messageId?: string }[] } } | null;
  const r = data?.SMSMessageData?.Recipients?.[0];
  if (res.ok && r && /success/i.test(r.status ?? "")) return { ok: true, id: r.messageId };
  return { ok: false, error: `africastalking ${res.status}: ${r?.status ?? data?.SMSMessageData?.Message ?? "no response"}` };
}

export async function sendSms(to: string, body: string): Promise<"sent" | "logged" | "failed"> {
  outbox.push({ channel: "sms", to, body, at: new Date().toISOString() });
  const list = smsProviders();
  if (list.length === 0) {
    if (!config.isProd) { console.log(`[sms:dev] to=${to} ${body}`); return "logged"; }
    console.error("[sms] no SMS provider set up: set TERMII_API_KEY + TERMII_BASE_URL and/or AT_SMS_API_KEY + AT_USERNAME");
    return "failed";
  }
  for (const p of list) {
    try {
      const r = p === "termii" ? await sendTermii(to, body) : await sendAfricasTalking(to, body);
      if (r.ok) return "sent";
      console.error(`[sms] ${r.error}`);
    } catch (e) {
      console.error(`[sms] ${p} unreachable: ${(e as Error).message}`);
    }
  }
  return "failed";
}

// ----------------------------------------------------------------------------------------------------- WhatsApp
type WaResult = { delivery: "sent" | "logged" | "failed"; id?: string };
let waFetch: typeof fetch = (...a) => fetch(...a);
/** Tests only: replace the network call. */
export function setWhatsAppFetch(f: typeof fetch | null) { waFetch = f ?? ((...a) => fetch(...a)); }

/** One message to the Cloud API. Never throws: an unreachable Meta is "failed", so callers can fall back to SMS. */
async function postWhatsApp(toDigits: string, log: string, message: Record<string, unknown>): Promise<WaResult> {
  outbox.push({ channel: "whatsapp", to: toDigits, body: log, at: new Date().toISOString() });
  const { token, phoneNumberId, graphVersion } = config.whatsapp;
  if (!token || !phoneNumberId) {
    if (!config.isProd) console.log(`[whatsapp:dev] to=${toDigits} ${log}`);
    return { delivery: "logged" };
  }
  try {
    const res = await waFetch(`https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to: toDigits, ...message }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      console.error(`[whatsapp] ${message.type} failed ${res.status}: ${await res.text()}`);
      return { delivery: "failed" };
    }
    const data = (await res.json()) as { messages?: { id: string }[] };
    return { delivery: "sent", id: data.messages?.[0]?.id };
  } catch (e) {
    console.error(`[whatsapp] unreachable: ${(e as Error).message}`);
    return { delivery: "failed" };
  }
}

/** WhatsApp Cloud API text message. Free-form text is only allowed within 24 h of the user's last message. */
export const sendWhatsAppText = (toDigits: string, body: string) =>
  postWhatsApp(toDigits, body, { type: "text", text: { preview_url: false, body } });

/**
 * WhatsApp Cloud API template message: the only kind allowed outside the 24 h window, so it's what job alerts use.
 * params fill the template's body placeholders {{1}}, {{2}}… in order.
 */
export const sendWhatsAppTemplate = (toDigits: string, template: string, params: string[]) =>
  postWhatsApp(toDigits, `[template ${template}] ${params.join(" | ")}`, {
    type: "template",
    template: {
      name: template, language: { code: config.whatsapp.templates.language },
      components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text: text.slice(0, 1000) })) }],
    },
  });

/** A sign-in or PIN code, in an Authentication template with a "Copy code" button (Meta wants the code in both places). */
export const sendWhatsAppCode = (toDigits: string, code: string) => {
  const { code: name, language } = config.whatsapp.templates;
  const parameters = [{ type: "text", text: code }];
  return postWhatsApp(toDigits, `[template ${name}] ${code}`, {
    type: "template",
    template: {
      name, language: { code: language },
      components: [{ type: "body", parameters }, { type: "button", sub_type: "url", index: "0", parameters }],
    },
  });
};

/**
 * Masked call through Africa's Talking Voice: their platform rings the caller from Hourpay's virtual number; when they
 * answer, our callback (/v1/voice/callback) tells it to dial the other person. Neither sees the other's number.
 * Env: VOICE_PROVIDER_KEY, VOICE_USERNAME, VOICE_FROM_NUMBER (the virtual number, +234…), VOICE_CALLBACK_SECRET.
 * Without a key (dev) the call is logged, not placed.
 */
export async function startMaskedCall(callerPhone: string): Promise<{ status: "ringing" | "logged" | "failed"; providerRef?: string }> {
  outbox.push({ channel: "voice", to: callerPhone, body: "masked call", at: new Date().toISOString() });
  const key = process.env.VOICE_PROVIDER_KEY, username = process.env.VOICE_USERNAME, from = process.env.VOICE_FROM_NUMBER;
  if (!key || !username || !from) {
    if (!config.isProd) console.log(`[voice:dev] would ring ${callerPhone}, then connect the other person`);
    return { status: "logged" };
  }
  const res = await fetch("https://voice.africastalking.com/call", {
    method: "POST",
    headers: { apiKey: key, Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username, from, to: callerPhone }),
  });
  if (!res.ok) {
    console.error(`[voice] call failed ${res.status}: ${await res.text()}`);
    return { status: "failed" };
  }
  const data = (await res.json()) as { entries?: { status: string; sessionId?: string }[]; errorMessage?: string };
  const e = data.entries?.[0];
  if (!e?.sessionId || !/queued/i.test(e.status)) {
    console.error(`[voice] call not queued: ${e?.status ?? data.errorMessage ?? "no entry"}`);
    return { status: "failed" };
  }
  return { status: "ringing", providerRef: e.sessionId };
}

/**
 * Email through Resend (https://resend.com) when RESEND_API_KEY and EMAIL_FROM are set ("Hourpay <partners@…>");
 * otherwise logged (dev). Marketing emails carry List-Unsubscribe headers (one-click, RFC 8058).
 */
export async function sendEmail(m: { to: string; subject: string; html: string; text: string; unsubscribeUrl?: string; replyTo?: string }): Promise<{ delivery: "sent" | "logged" | "failed"; id?: string }> {
  outbox.push({ channel: "email", to: m.to, body: `${m.subject}\n${m.text}`, at: new Date().toISOString() });
  const key = process.env.RESEND_API_KEY, from = process.env.EMAIL_FROM;
  if (!key || !from) {
    if (!config.isProd) console.log(`[email:dev] to=${m.to} subject="${m.subject}"`);
    return { delivery: "logged" };
  }
  const headers: Record<string, string> = {};
  if (m.unsubscribeUrl) { headers["List-Unsubscribe"] = `<${m.unsubscribeUrl}>`; headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click"; }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [m.to], subject: m.subject, html: m.html, text: m.text, headers, ...(m.replyTo ? { reply_to: m.replyTo } : {}) }),
  });
  if (!res.ok) {
    console.error(`[email] failed ${res.status}: ${await res.text()}`);
    return { delivery: "failed" };
  }
  const data = (await res.json()) as { id?: string };
  return { delivery: "sent", id: data.id };
}
