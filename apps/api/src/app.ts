import type { IncomingHttpHeaders } from "node:http";
import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import { ZodError } from "zod";
import type { Db } from "./db.js";
import { config } from "./config.js";
import { ApiError, safeEqual } from "./lib/util.js";
import { authRoutes } from "./modules/auth.js";
import { profileRoutes } from "./modules/profile.js";
import { livenessRoutes } from "./modules/liveness/routes.js";
import type { LivenessProvider } from "./modules/liveness/providers.js";
import { marketplaceRoutes } from "./modules/marketplace.js";
import { gigRoutes } from "./modules/gigs.js";
import { performanceRoutes } from "./modules/performance.js";
import { crmRoutes } from "./modules/crm/routes.js";
import { workRoutes } from "./modules/work.js";
import { cashRoutes } from "./modules/cash.js";
import { avatarRoutes } from "./modules/avatars.js";
import { walletRoutes } from "./modules/wallet.js";
import { paymentRoutes } from "./modules/payments/routes.js";
import { socialRoutes } from "./modules/social/routes.js";
import { mediaRoutes } from "./modules/media.js";
import { integrityRoutes } from "./modules/integrity.js";
import { supportRoutes } from "./modules/support.js";
import { locationRoutes } from "./modules/locations.js";
import { assessmentRoutes } from "./modules/assessments.js";
import { businessRoutes } from "./modules/businesses.js";
import { insightsRoutes } from "./modules/insights.js";
import { profileShareRoutes } from "./modules/profiles.js";
import { adminRoutes } from "./modules/admin.js";
import { adminOpsRoutes } from "./modules/admin-ops.js";
import { countryRoutes } from "./modules/countries.js";
import { settingsRoutes } from "./modules/settings.js";
import { adminDetailRoutes } from "./modules/admin-detail.js";
import { adminLocationRoutes } from "./modules/admin-locations.js";
import { registerSafetyPager } from "./modules/safety-oncall.js";
import { readinessRoutes } from "./modules/readiness.js";
import { availabilityRoutes } from "./modules/availability.js";
import { reviewRoutes } from "./modules/reviews.js";
import { trainingOpsRoutes } from "./modules/training-ops.js";
import { receiptRoutes } from "./modules/receipts.js";
import { safetyRoutes } from "./modules/safety.js";
import { verificationRoutes } from "./modules/verification.js";
import { certificateRoutes } from "./modules/certificates.js";
import { rescheduleRoutes } from "./modules/reschedule.js";
import { pinRoutes } from "./modules/pin.js";
import { biometricRoutes } from "./modules/biometric.js";
import { chatRoutes } from "./modules/chat.js";
import { notifyRoutes } from "./modules/notify.js";
import { callRoutes } from "./modules/calls.js";

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: string;
  }
}

export async function buildApp(db: Db, opts: { logger?: boolean; livenessProvider?: LivenessProvider } = {}): Promise<FastifyInstance> {
  registerSafetyPager(db);
  // Behind a front door on another network, the visitor's address comes from it alone (config.edgeSecret).
  const viaEdge = (h: IncomingHttpHeaders) => safeEqual(String(h["x-hourpay-edge"] ?? ""), config.edgeSecret);
  const rewriteUrl = (req: { url?: string; headers: IncomingHttpHeaders }) => {
    if (config.edgeSecret && viaEdge(req.headers)) req.headers["x-forwarded-for"] = String(req.headers["x-hourpay-visitor"] ?? "");
    return req.url ?? "/";
  };
  const app = Fastify({ rewriteUrl, pluginTimeout: 60_000, logger: opts.logger ?? false, bodyLimit: 2_000_000, trustProxy: config.trustProxy === true ? true : (_addr: string, hop: number) => hop < Number(config.trustProxy) });

  if (config.edgeSecret) app.addHook("onRequest", async (req) => {
    if (req.url !== "/healthz" && !viaEdge(req.headers)) throw new ApiError(403, "forbidden", "Please use hourpay.live");
  });

  // Keep the raw body: webhook signatures (WhatsApp, liveness vendor, PSP) are computed over the exact bytes.
  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    req.rawBody = body as string;
    try {
      done(null, body ? JSON.parse(body as string) : {});
    } catch {
      done(new ApiError(400, "bad_json", "Request body is not valid JSON"), undefined);
    }
  });

  await app.register(cors, {
    origin: config.isProd ? [config.webOrigin] : true,
    allowedHeaders: ["Content-Type", "Authorization", "X-Device-Id", "Idempotency-Key", "X-Transaction-Pin", "X-Transaction-Auth"],
  });

  app.addHook("onSend", async (_req, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "strict-origin-when-cross-origin");
    reply.header("Cache-Control", "no-store");
    return payload;
  });

  // RFC 9457-style problem responses.
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ApiError) {
      return reply.status(err.status).send({ type: `${config.site.url}/problems/${err.code}`, code: err.code, title: err.message, status: err.status, ...err.extra });
    }
    if (err instanceof ZodError) {
      const first = err.issues[0];
      return reply.status(400).send({
        code: "validation_error", status: 400,
        title: first ? `${first.path.join(".") || "body"}: ${first.message}` : "Invalid request",
        issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }
    const status = (err as any).statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    return reply.status(status).send({
      code: status >= 500 ? "internal_error" : "request_error", status,
      title: status >= 500 ? "Something went wrong on our side" : (err as Error).message,
      ...(config.isProd ? {} : { detail: (err as Error).message }),
    });
  });

  // Any `:id` route param must be a UUID; anything else is simply "not found".
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  app.addHook("preValidation", async (req) => {
    const id = (req.params as Record<string, string> | undefined)?.id;
    if (id !== undefined && !UUID.test(id)) throw new ApiError(404, "not_found", "Not found");
  });

  app.get("/healthz", async () => ({ ok: true }));
  app.get("/readyz", async () => {
    await db.query("SELECT 1");
    return { ok: true };
  });

  authRoutes(app, db);
  pinRoutes(app, db);
  biometricRoutes(app, db);
  profileRoutes(app, db);
  avatarRoutes(app, db);
  livenessRoutes(app, db, opts.livenessProvider);
  marketplaceRoutes(app, db);
  gigRoutes(app, db);
  performanceRoutes(app, db);
  crmRoutes(app, db);
  chatRoutes(app, db);
  notifyRoutes(app, db);
  callRoutes(app, db);
  workRoutes(app, db);
  cashRoutes(app, db);
  walletRoutes(app, db);
  paymentRoutes(app, db);
  socialRoutes(app, db);
  integrityRoutes(app, db);
  mediaRoutes(app, db); // after socialRoutes, which adds the file upload body parser
  supportRoutes(app, db);
  locationRoutes(app, db);
  assessmentRoutes(app, db);
  businessRoutes(app, db);
  insightsRoutes(app, db);
  profileShareRoutes(app, db);
  adminRoutes(app, db);
  adminOpsRoutes(app, db);
  settingsRoutes(app, db);
  countryRoutes(app, db);
  adminDetailRoutes(app, db);
  adminLocationRoutes(app, db);
  readinessRoutes(app);
  availabilityRoutes(app, db);
  reviewRoutes(app, db);
  trainingOpsRoutes(app, db);
  receiptRoutes(app, db);
  safetyRoutes(app, db);
  verificationRoutes(app, db);
  certificateRoutes(app, db);
  rescheduleRoutes(app, db);
  return app;
}
