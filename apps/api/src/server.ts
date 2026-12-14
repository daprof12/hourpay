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

const db = await openDb();
await loadSettings(db); // staff changes from Admin → Settings
const app = await buildApp(db, { logger: true });

// Timers (auto-approval, handshake timeouts, offer expiry), then upkeep (close stale jobs and refund, reminders).
// Production: a dedicated worker with a queue.
const sweep = setInterval(() => loadSettings(db).then(() => runSweeps(db)).then(() => runUpkeep(db)).then(() => runCrm(db)).catch((e) => app.log.error(e)), 30_000);
// Deposits and payouts whose webhook never came: ask the provider (every minute).
const payments = setInterval(() => reconcilePayments(db).catch((e) => app.log.error(e)), 60_000);
// Social: queue today's autopilot posts after each channel's post time, then send approved posts that are due.
const social = setInterval(() => runAutopilot(db).then(() => publishDue(db)).then(() => runGrowth(db)).catch((e) => app.log.error(e)), 60_000);

await app.listen({ port: config.port, host: "0.0.0.0" });
if (config.isProd) logReadiness(); // which outside services are still missing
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
