import type { FastifyInstance } from "fastify";
import { config } from "../config.js";
import { storageOn } from "../lib/storage.js";
import { requireAdmin } from "./auth.js";
import { smsProviders } from "./messaging.js";
import { providers } from "./payments/providers.js";
import { testServices } from "./readiness-tests.js";
import { oncallPhones } from "./safety-oncall.js";

/**
 * Launch readiness: which outside services are set up. Shown in Admin → Settings and logged at start-up in production.
 * `ok` first means the settings are present; checkReadiness() then asks each provider whether it accepts them
 * (readiness-tests.ts). Values are never shown.
 */
export interface Check { key: string; label: string; ok: boolean; required: boolean; help: string; problem?: string; note?: string }

const local = (u: string) => /localhost|127\.0\.0\.1/.test(u);

export function readiness(): Check[] {
  const pay = providers().filter((p) => p.name !== "sandbox");
  const e = process.env;
  return [
    { key: "database", label: "Database", required: true, ok: !!config.databaseUrl, help: "DATABASE_URL: managed Postgres. Without it the app uses the built-in dev database." },
    { key: "files", label: "File storage (Supabase)", required: false, ok: storageOn(), help: "SUPABASE_URL + SUPABASE_SECRET_KEY. Without it, uploaded evidence is only on the API server's disk." },
    { key: "domain", label: "Web address", required: true, ok: !local(config.webOrigin) && !local(config.payments.appUrl), help: "WEB_ORIGIN and APP_URL: the public https address of the web app." },
    { key: "sms", label: "SMS (sign-in codes)", required: true, ok: smsProviders().length > 0, help: "TERMII_API_KEY + TERMII_BASE_URL + TERMII_SENDER_ID, and/or AT_SMS_API_KEY + AT_USERNAME as a backup. Nobody can sign in without it." },
    { key: "identity", label: "NIN check", required: true, ok: config.kyc.provider !== "mock", help: "DOJAH_APP_ID + DOJAH_SECRET_KEY (DOJAH_SANDBOX=true for test keys)." },
    { key: "face", label: "Face check", required: true, ok: config.liveness.provider !== "mock", help: "LIVENESS_PROVIDER=dojah matches a camera frame to the NIN photo. It does not yet catch a photo held up to the camera: that needs the provider's capture SDK." },
    { key: "payments", label: "Payments (add money, pay out)", required: true, ok: pay.length > 0, help: "PAYSTACK_SECRET_KEY and/or FLUTTERWAVE_SECRET_KEY (+ FLUTTERWAVE_WEBHOOK_HASH). Point each provider's webhook at /v1/webhooks/paystack or /v1/webhooks/flutterwave." },
    { key: "payin", label: "Pay-in bank accounts", required: true, ok: pay.some((p) => p.createPayInAccount), help: "Paystack with Dedicated Virtual Accounts enabled on your business (PAYSTACK_DVA_BANK)." },
    { key: "whatsapp", label: "WhatsApp", required: true, ok: !!(config.whatsapp.token && config.whatsapp.phoneNumberId), help: "WHATSAPP_TOKEN + WHATSAPP_PHONE_NUMBER_ID, and the four templates approved in WhatsApp Manager (hourpay_code carries sign-in codes; until it's approved they go by SMS)." },
    { key: "push", label: "Push notifications", required: true, ok: !!(e.VAPID_PUBLIC_KEY && e.VAPID_PRIVATE_KEY), help: "VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY (see .env.example for the command that makes them)." },
    { key: "safety", label: "Safety on-call", required: true, ok: config.safety.oncallPhones.length > 0, help: `SAFETY_ONCALL_PHONES: who is paged for SOS. Now paging ${oncallPhones().length} staff phone(s) from ADMIN_PHONES instead.` },
    { key: "ai", label: "Claude (skill tests, drafts)", required: true, ok: config.ai.enabled, help: "ANTHROPIC_API_KEY. Without it, skill tests come from the question bank (5+ questions per skill)." },
    { key: "legal", label: "Terms and Privacy reviewed", required: true, ok: e.LEGAL_REVIEWED === "true", help: "Have a lawyer review /terms and /privacy, then set LEGAL_REVIEWED=true (removes the draft notice)." },
    { key: "email", label: "Email", required: false, ok: !!(e.RESEND_API_KEY && e.EMAIL_FROM), help: "RESEND_API_KEY + EMAIL_FROM, for partner and CRM emails." },
    { key: "voice", label: "Masked calls", required: false, ok: !!(e.VOICE_PROVIDER_KEY && e.VOICE_USERNAME && e.VOICE_FROM_NUMBER), help: "Africa's Talking Voice: VOICE_PROVIDER_KEY, VOICE_USERNAME, VOICE_FROM_NUMBER, VOICE_CALLBACK_SECRET." },
    { key: "canva", label: "Canva (edit designs)", required: false, ok: !!(config.social.canvaClientId && config.social.canvaClientSecret), help: "CANVA_CLIENT_ID + CANVA_CLIENT_SECRET from a Canva integration (canva.dev), with return navigation on. Setup steps: Admin → Social → Channels." },
  ];
}

/** The checks, with each service that is set up really tested: `problem` when its provider refuses it. */
export async function checkReadiness(fresh = false): Promise<Check[]> {
  const checks = readiness(), tested = await testServices(checks.filter((c) => c.ok).map((c) => c.key), fresh);
  return checks.map((c) => {
    const t = c.ok ? tested[c.key] : undefined;
    return !t ? c : t.state === "bad" ? { ...c, ok: false, problem: t.say } : { ...c, ...(t.say ? { note: t.say } : {}) };
  });
}

export async function logReadiness() {
  const missing = (await checkReadiness()).filter((c) => c.required && !c.ok);
  if (missing.length === 0) return console.log("[launch] all required services are set up");
  console.warn(`[launch] NOT READY: ${missing.length} required service(s) missing or not working: ${missing.map((c) => c.label + (c.problem ? " (not working)" : "")).join(", ")}. See Admin → Settings → Launch readiness.`);
}

export function readinessRoutes(app: FastifyInstance) {
  app.get("/v1/admin/readiness", { preHandler: requireAdmin }, async (req) => {
    const checks = await checkReadiness((req.query as { fresh?: string }).fresh === "1");
    return { ready: checks.every((c) => c.ok || !c.required), checks };
  });
}
