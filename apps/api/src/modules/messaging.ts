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
