import { config } from "../config.js";

/**
 * Outbound messaging adapters. In dev (no provider credentials) messages are logged, not sent.
 * Production: SMS via an aggregator (Termii / Africa's Talking) with failover; WhatsApp via Meta Cloud API.
 */
export const outbox: { channel: string; to: string; body: string; at: string }[] = []; // dev/test inspection

export async function sendSms(to: string, body: string): Promise<"sent" | "logged"> {
  outbox.push({ channel: "sms", to, body, at: new Date().toISOString() });
  if (!process.env.SMS_PROVIDER_KEY) {
    if (!config.isProd) console.log(`[sms:dev] to=${to} ${body}`);
    return "logged";
  }
  // TODO(prod): call the SMS aggregator here, with a second vendor as failover.
  return "sent";
}

/** WhatsApp Cloud API text message. Free-form text is only allowed within 24 h of the user's last message. */
export async function sendWhatsAppText(toDigits: string, body: string): Promise<{ delivery: "sent" | "logged" | "failed"; id?: string }> {
  outbox.push({ channel: "whatsapp", to: toDigits, body, at: new Date().toISOString() });
  const { token, phoneNumberId, graphVersion } = config.whatsapp;
  if (!token || !phoneNumberId) {
    if (!config.isProd) console.log(`[whatsapp:dev] to=${toDigits} ${body}`);
    return { delivery: "logged" };
  }
  const res = await fetch(`https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: toDigits, type: "text", text: { preview_url: false, body } }),
  });
  if (!res.ok) {
    console.error(`[whatsapp] send failed ${res.status}: ${await res.text()}`);
    return { delivery: "failed" };
  }
  const data = (await res.json()) as { messages?: { id: string }[] };
  return { delivery: "sent", id: data.messages?.[0]?.id };
}

/**
 * WhatsApp Cloud API template message: the only kind allowed outside the 24 h window, so it's what job alerts use.
 * params fill the template's body placeholders {{1}}, {{2}}… in order.
 */
export async function sendWhatsAppTemplate(toDigits: string, template: string, params: string[]): Promise<{ delivery: "sent" | "logged" | "failed"; id?: string }> {
  outbox.push({ channel: "whatsapp", to: toDigits, body: `[template ${template}] ${params.join(" | ")}`, at: new Date().toISOString() });
  const { token, phoneNumberId, graphVersion, templates } = config.whatsapp;
  if (!token || !phoneNumberId) {
    if (!config.isProd) console.log(`[whatsapp:dev] template=${template} to=${toDigits} ${params.join(" | ")}`);
    return { delivery: "logged" };
  }
  const res = await fetch(`https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp", to: toDigits, type: "template",
      template: {
        name: template, language: { code: templates.language },
        components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text: text.slice(0, 1000) })) }],
      },
    }),
  });
  if (!res.ok) {
    console.error(`[whatsapp] template ${template} failed ${res.status}: ${await res.text()}`);
    return { delivery: "failed" };
  }
  const data = (await res.json()) as { messages?: { id: string }[] };
  return { delivery: "sent", id: data.messages?.[0]?.id };
}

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
