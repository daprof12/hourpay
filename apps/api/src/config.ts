// Central configuration. Every value can be overridden by environment variables (see .env.example).
const env = process.env;
const isProd = env.NODE_ENV === "production";

function required(name: string, devDefault: string): string {
  const v = env[name];
  if (v) return v;
  if (isProd) throw new Error(`Missing required env var ${name}`);
  return devDefault;
}

// The public site and its contact address (the Terms and Privacy pages, push notifications, CRM email, error links).
const siteDomain = env.SITE_DOMAIN ?? "hourpay.live";
export const config = {
  isProd,
  // Photos, videos and PDFs people add to jobs, gigs and work days (a persistent volume in production).
  media: { dir: env.MEDIA_DIR ?? "./.data/media" },
  // Supabase Storage: private buckets that keep every uploaded file (lib/storage.ts). Empty: this server's disk only.
  storage: { url: env.SUPABASE_URL ?? "", key: env.SUPABASE_SECRET_KEY ?? "" },
  site: { domain: siteDomain, url: `https://${siteDomain}`, email: env.CONTACT_EMAIL ?? `info@${siteDomain}` },
  port: Number(env.PORT ?? 4000),
  // Postgres connection string for production. Empty → embedded PGlite (real Postgres in WASM) for local dev.
  databaseUrl: isProd ? required("DATABASE_URL", "") : env.DATABASE_URL ?? "", // production: managed Postgres only (no embedded fallback)
  pgliteDir: env.PGLITE_DIR ?? "./.data/pg",
  jwtSecret: required("JWT_SECRET", "dev-only-secret-change-me-0123456789abcdef"),
  accessTtlSec: 15 * 60,
  refreshTtlSec: 30 * 24 * 3600,
  otpDevEcho: !isProd && env.OTP_DEV_ECHO !== "false", // return OTP in API response in dev only
  // SMS-pumping guard on /v1/auth/otp/request (on top of the 60 s per-phone cooldown). Shared networks (campus,
  // office, mobile carrier NAT) put many people behind one IP, so the per-IP limits are generous.
  otpLimits: {
    perIp10Min: Number(env.OTP_LIMIT_IP_10MIN ?? 10),
    perIpDay: Number(env.OTP_LIMIT_IP_DAY ?? 60),
    globalHour: Number(env.OTP_LIMIT_GLOBAL_HOUR ?? 3000), // circuit breaker across all IPs
  },
  // Proxy hops in front of the API whose X-Forwarded-For we trust. Production: Cloudflare → load balancer = 2.
  // Never "true" in production: that lets any caller forge their IP (and dodge the limits above).
  // Set when the API runs apart from its front door (ops/cloudflare/free.ts): only callers with this secret are served.
  edgeSecret: env.EDGE_SECRET ?? "",
  trustProxy: env.TRUST_PROXY_HOPS ? Number(env.TRUST_PROXY_HOPS) : isProd ? 2 : true,
  // Staff phones (E.164). Required in production: no default admin there. Removing a phone revokes admin at once.
  adminPhones: required("ADMIN_PHONES", "+2348000000000").split(",").map((s) => s.trim()).filter(Boolean),
  webOrigin: env.WEB_ORIGIN ?? "http://localhost:5173",
  // 24/7 Safety on-call (E.164, comma-separated): paged by SMS + WhatsApp for SOS and other urgent alerts until someone
  // acknowledges. Empty: the staff phones (ADMIN_PHONES) are paged instead.
  safety: { oncallPhones: (env.SAFETY_ONCALL_PHONES ?? "").split(",").map((s) => s.trim()).filter(Boolean) },

  fees: { employerBps: 1000, workerBps: 500 }, // 10% / 5% (basis points)
  // Money in and out. Test keys (sk_test_…, FLWSECK_TEST-…) use each provider's sandbox; no keys at all = local
  // sandbox (dev and tests only). See modules/payments/providers.ts.
  payments: {
    paystackSecret: env.PAYSTACK_SECRET_KEY ?? "",
    paystackSecretGh: env.PAYSTACK_SECRET_KEY_GH ?? "",        // a Paystack business registered in Ghana has its own keys
    paystackPublic: env.PAYSTACK_PUBLIC_KEY ?? "",
    flutterwaveSecret: env.FLUTTERWAVE_SECRET_KEY ?? "",
    flutterwavePublic: env.FLUTTERWAVE_PUBLIC_KEY ?? "",
    flutterwaveWebhookHash: env.FLUTTERWAVE_WEBHOOK_HASH ?? "", // the "secret hash" set in the Flutterwave dashboard
    payoutProvider: env.PAYOUT_PROVIDER ?? "",                  // paystack | flutterwave (default: the first with keys)
    appUrl: env.APP_URL ?? env.WEB_ORIGIN ?? "http://localhost:5173", // where checkout sends the user back
    customerEmailDomain: env.PAYMENT_EMAIL_DOMAIN ?? `customers.${siteDomain}`, // providers need an email; users only have phones
    minDepositKobo: 100_00,
    maxDepositKobo: 5_000_000_00,
  },
  // Bank shown on each user's Hourpay pay-in account (the virtual account a transfer, USSD or POS deposit goes to).
  payInBank: process.env.PAY_IN_BANK ?? "Wema Bank",
  // Home, family and driving jobs (categories marked high_safety) only take Verified+ workers (Level 3: two guarantors).
  verifiedPlusForHighSafety: env.VERIFIED_PLUS_FOR_HIGH_SAFETY !== "false",
  vetting: {
    centreShareBps: 7000,        // physical assessment: 70% to the assessment centre, 30% Hourpay
    validityMonths: 24,          // "Vetted" badge lasts 2 years, then re-assess
    retakeCooldownDays: 7,       // after a fail
    onlinePassCarryDays: 180,    // a passed online test counts for a practical-only retake for this long
    onlineQuestions: 10,         // asked per online test (fewer if the bank is smaller)
    onlineMinutes: 15,
    minBankSize: 5,              // below this the online stage is skipped (practical only)
    checkinMinutes: 15,
    checkinEarlyMin: 60,         // check in only on the booked day (Lagos time), or up to this long before the slot
    rescheduleLimit: 2,          // a booked practical can be moved this many times
    rescheduleCutoffMin: 120,    // ...up to this long before the slot (or any time after a missed one)
    cancelBookingHours: 24,      // a booking can be cancelled up to this long before the slot
    centreHoldDays: 14,          // a centre's share is paid this long after the result, if no audit or complaint stops it
    auditSampleBps: 1000,        // 10% of practical passes are picked for a Hourpay audit before the centre is paid
    flagPassRateGapPts: 20,      // flag a centre whose pass rate is this far above the network's (with enough results)
    flagMinResults: 10,
    complaintsForReview: 2,      // upheld disputes, no-shows and 1-2 star hirer ratings (in the vetted skill) that put a badge up for review
    probationResults: 20,        // after a suspension, this many of the centre's results are all audited
    causeRetakeWaitDays: 30,     // default wait before re-assessment when staff revoke vetting for cause
    practicalEvidence: true,     // a practical result needs at least one photo or video of the finished work
  },
  training: { commissionBps: 1500, cancelWindowHours: 48, overdueGraceDays: 14 }, // overdue = course length + grace, still not marked complete // 15% to Hourpay
  geofenceM: 150,
  clockInEarlyMin: 60, // a worker can clock in from this long before the shift's start time, not earlier
  offerTtlMin: 24 * 60,
  maxCounterRounds: 2,
  // Job alerts and bookings (availability.ts, notify.ts matchJob, ranking.ts). Editable in Admin → Settings.
  matching: {
    newcomerAlertSlots: 10,   // of the 50 alert places for each new job, kept for workers with fewer than 3 paid jobs
    travelBufferMin: 60,      // gap needed between two on-site bookings
    alertsPerJob: 50,         // workers alerted about each new job, best fit first
    alertsPerHour: 10,        // most job alerts one worker gets in an hour
    // How much each thing counts when jobs, workers and offers are ordered (ranking.ts): 100 = as designed, 0 = ignored, 200 = double.
    distancePct: 100, trustPct: 100, vettedPct: 100, payPct: 100,
    firstJobBoost: 6,         // points added for a worker with no paid job yet, in the offers a hirer sees
  },

  // Social media engine (docs/19 §17). A platform with no token stays "manual": copy, download, mark as posted.
  social: {
    publicUrl: env.PUBLIC_URL ?? env.WEB_ORIGIN ?? "http://localhost:5173",       // links in posts
    mediaBaseUrl: env.SOCIAL_MEDIA_BASE_URL ?? env.API_PUBLIC_URL ?? `http://localhost:${env.PORT ?? 4000}`, // where platforms fetch card images
    launchDate: env.LAUNCH_DATE ?? "",                                             // YYYY-MM-DD: enables the countdown
    autopilot: env.SOCIAL_AUTOPILOT !== "false",
    mediaDir: env.SOCIAL_MEDIA_DIR ?? "./.data/social",
    graphVersion: env.META_GRAPH_VERSION ?? "v21.0",
    facebookPageId: env.FACEBOOK_PAGE_ID ?? "", facebookPageToken: env.FACEBOOK_PAGE_TOKEN ?? "",
    instagramUserId: env.INSTAGRAM_USER_ID ?? "", instagramToken: env.INSTAGRAM_TOKEN ?? env.FACEBOOK_PAGE_TOKEN ?? "",
    threadsUserId: env.THREADS_USER_ID ?? "", threadsToken: env.THREADS_TOKEN ?? "",
    linkedinOrgUrn: env.LINKEDIN_ORG_URN ?? "", linkedinToken: env.LINKEDIN_TOKEN ?? "", linkedinVersion: env.LINKEDIN_API_VERSION ?? "202510",
    xToken: env.X_USER_TOKEN ?? "",                                                // OAuth 2.0 user-context token with tweet.write
    googleClientId: env.GOOGLE_CLIENT_ID ?? "", googleClientSecret: env.GOOGLE_CLIENT_SECRET ?? "",
    youtubeRefreshToken: env.YOUTUBE_REFRESH_TOKEN ?? "",
    gbpRefreshToken: env.GBP_REFRESH_TOKEN ?? "", gbpLocation: env.GBP_LOCATION ?? "", // accounts/{a}/locations/{l}
    tiktokToken: env.TIKTOK_TOKEN ?? "",
    telegramBotToken: env.TELEGRAM_BOT_TOKEN ?? "", telegramChatId: env.TELEGRAM_CHAT_ID ?? "",
    // Connecting accounts from Admin → Social → Channels. Tokens are stored encrypted with SOCIAL_TOKEN_KEY.
    tokenKey: required("SOCIAL_TOKEN_KEY", "dev-social-token-key"),
    weeklyInsights: env.SOCIAL_WEEKLY_INSIGHTS !== "false",            // a weekly report from Claude (when ANTHROPIC_API_KEY is set)
    // "Sign in with…" needs each platform's app keys; without them, admins paste a token instead.
    oauthRedirectUrl: env.SOCIAL_OAUTH_REDIRECT_URL ?? `${env.API_PUBLIC_URL ?? `http://localhost:${env.PORT ?? 4000}`}/v1/social/oauth/callback`,
    // Canva (Edit in Canva, social/canva.ts): an integration from canva.dev. Its redirect URL is canvaRedirectUrl; its
    // return-navigation URL is WEB_ORIGIN + /admin/social/canva-return.
    canvaClientId: env.CANVA_CLIENT_ID ?? "", canvaClientSecret: env.CANVA_CLIENT_SECRET ?? "",
    canvaRedirectUrl: env.CANVA_REDIRECT_URL ?? `${env.API_PUBLIC_URL ?? `http://localhost:${env.PORT ?? 4000}`}/v1/social/canva/callback`,
    metaAppId: env.META_APP_ID ?? "", metaAppSecret: env.META_APP_SECRET ?? "",
    threadsAppId: env.THREADS_APP_ID ?? "", threadsAppSecret: env.THREADS_APP_SECRET ?? "",
    linkedinClientId: env.LINKEDIN_CLIENT_ID ?? "", linkedinClientSecret: env.LINKEDIN_CLIENT_SECRET ?? "",
    xClientId: env.X_CLIENT_ID ?? "", xClientSecret: env.X_CLIENT_SECRET ?? "",
    tiktokClientKey: env.TIKTOK_CLIENT_KEY ?? "", tiktokClientSecret: env.TIKTOK_CLIENT_SECRET ?? "",
  },
  // Identity: NIN lookup and selfie-vs-NIN-photo match (modules/identity.ts). Dojah keys switch it on.
  kyc: {
    provider: (env.KYC_PROVIDER ?? (env.DOJAH_SECRET_KEY ? "dojah" : "mock")) as "dojah" | "mock",
    dojahAppId: env.DOJAH_APP_ID ?? "",
    dojahSecret: env.DOJAH_SECRET_KEY ?? "",
    dojahBaseUrl: env.DOJAH_BASE_URL ?? (env.DOJAH_SANDBOX === "true" ? "https://sandbox.dojah.io" : "https://api.dojah.io"),
    // Encrypts each user's NIN at rest (32+ random characters). Changing it makes stored NINs unreadable.
    encryptionKey: required("KYC_ENCRYPTION_KEY", "dev-kyc-encryption-key"),
  },
  liveness: {
    // mock (dev) | dojah (selfie matched to the NIN photo) | vendor (a callback-based vendor, docs/13)
    provider: env.LIVENESS_PROVIDER ?? (env.DOJAH_SECRET_KEY ? "dojah" : "mock"),
    callbackSecret: required("LIVENESS_CALLBACK_SECRET", "dev-liveness-callback-secret"),
    resultTtlMs: 5 * 60_000,
    matchThreshold: Number(env.LIVENESS_MATCH_THRESHOLD ?? 0.85),
    // Large Transaction Shield (OPay-style): money-out at or above this needs a fresh face check.
    defaultShieldKobo: 50_000_00, // ₦50,000
    maxShieldKobo: 200_000_00, // users may lower the shield, never raise it above ₦200,000
    // Accepting an offer asks for a face check only when one of these fires (modules/liveness/risk.ts).
    acceptRisk: {
      failedCheckDays: 7, // a failed or spoofed face check this recently
      safetyDays: 90, // a worker raised SOS, "leave safely" or a handshake mismatch on this hirer's visit
      burstPerHour: 5, // this many bookings in the past hour
      staleDays: 30, // no face check passed for this long
    },
  },

  whatsapp: {
    // Meta WhatsApp Business Cloud API. Without a token, outbound messages are logged (dev).
    token: env.WHATSAPP_TOKEN ?? "",
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID ?? "",
    appSecret: required("WHATSAPP_APP_SECRET", "dev-whatsapp-app-secret"),
    verifyToken: required("WHATSAPP_VERIFY_TOKEN", "dev-verify-token"),
    graphVersion: env.WHATSAPP_GRAPH_VERSION ?? "v21.0",
    supportNumber: env.SUPPORT_WHATSAPP_NUMBER ?? "2348133774698", // 0813 377 4698. Digits only, for wa.me links
    // Job alerts go out as approved message templates (free text is only allowed within 24 h of the person writing to us).
    // Register these in WhatsApp Manager first; the text to submit is in docs/06-process-flows.md §14.
    templates: {
      update: env.WHATSAPP_TEMPLATE_UPDATE ?? "hourpay_update", // everything else: {{1}} = the message
      jobAlert: env.WHATSAPP_TEMPLATE_JOB_ALERT ?? "hourpay_job_alert",
      autoApplied: env.WHATSAPP_TEMPLATE_AUTO_APPLIED ?? "hourpay_auto_applied",
      code: env.WHATSAPP_TEMPLATE_CODE ?? "hourpay_code", // category Authentication, "Copy code" button
      language: env.WHATSAPP_TEMPLATE_LANG ?? "en",
    },
    // Let people get sign-in and PIN codes on WhatsApp instead of SMS. SMS stays the backup either way.
    codes: env.WHATSAPP_CODES !== "false",
  },

  ai: {
    enabled: Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.HOURPAY_AI_ENABLED === "true"),
    model: "claude-opus-5-5",
  },
};
