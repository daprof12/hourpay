import { openDb } from "./db.js";
import { buildApp } from "./app.js";
import { config } from "./config.js";
import { runSweeps } from "./modules/work.js";
import { runUpkeep } from "./modules/upkeep.js";
import { loadSettings } from "./modules/settings.js";
import { runCrm } from "./modules/crm/core.js";
import { reconcilePayments } from "./modules/payments/routes.js";
import { providers } from "./modules/payments/providers.js";
import { publishDue, runAutopilot } from "./modules/social/routes.js";
import { runGrowth } from "./modules/social/insights.js";
import { logReadiness } from "./modules/readiness.js";
import { startStorage } from "./lib/storage.js";

const db = await openDb();
await loadSettings(db); // staff changes from Admin → Settings
const app = await buildApp(db, { logger: true });
startStorage().catch((e) => app.log.error(e)); // private buckets in Supabase, when set up

/** Runs a job again and again, but never two rounds at once: a slow database must not pile them up. */
function every(ms: number, job: () => Promise<unknown>) {
  let busy = false;
  return setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await job(); } catch (e) { app.log.error(e); } finally { busy = false; }
  }, ms);
}

// Timers (auto-approval, handshake timeouts, offer expiry), then upkeep (close stale jobs and refund, reminders).
// Production: a dedicated worker with a queue.
const sweep = every(30_000, async () => { await loadSettings(db); await runSweeps(db); await runUpkeep(db); await runCrm(db); });
// Deposits and payouts whose webhook never came: ask the provider (every minute).
const payments = every(60_000, () => reconcilePayments(db));
// Social: queue today's autopilot posts after each channel's post time, then send approved posts that are due.
const social = every(60_000, async () => { await runAutopilot(db); await publishDue(db); await runGrowth(db); });

await app.listen({ port: config.port, host: "0.0.0.0" });
if (config.isProd) logReadiness().catch((e) => console.error("[launch] readiness check failed", e)); // which outside services are missing or refused
app.log.info(`Hourpay API on :${config.port} (db=${config.databaseUrl ? "postgres" : "pglite"}, liveness=${config.liveness.provider}, ai=${config.ai.enabled ? config.ai.model : "template"}, payments=${providers().map((p) => p.name).join("+") || "none"})`);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    clearInterval(sweep);
    clearInterval(payments);
    clearInterval(social);
    await app.close();
    await db.close();
    process.exit(0);
  });
}
