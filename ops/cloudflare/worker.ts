import { DurableObject } from "cloudflare:workers";

/**
 * The front door on Cloudflare. Static files are served before this runs (see wrangler.jsonc); API paths come here and
 * are passed to the one container running the Hourpay API.
 */
interface Env { API: DurableObjectNamespace<HourpayApi>; [setting: string]: unknown }

const PORT = 4000;
const START_LIMIT_MS = 120_000; // a first start also creates the database tables
const STOP_LIMIT_MS = 60_000; // time to finish what it's doing before an update
const SIZE = "basic"; // 1/4 vCPU, 1 GB. The API uses about 160 MB, plus about 120 MB while converting a video
const STAY_UP_MS = 6 * 3600_000; // the longest allowed; the every-minute check keeps renewing it

/** Always the same one: the API's timers (auto-approval, payments, safety paging) must run once. In the EU, near the database. */
const api = (env: Env) => {
  const eu = env.API.jurisdiction("eu");
  return eu.get(eu.idFromName("main"), { locationHint: "weur" });
};

export default {
  fetch: (req, env) => api(env).fetch(req),
  scheduled: async (_event, env) => { await api(env).keepUp(); },
} satisfies ExportedHandler<Env>;

export class HourpayApi extends DurableObject<Env> {
  private starting: Promise<void> | null = null;
  private current = false; // this object restarts on every deploy, so this asks again whether the API is up to date

  /** Start the API if it isn't running or is out of date, and wait until it answers. Many callers share one start. */
  private up(): Promise<void> {
    if (this.ctx.container!.running && this.current) return Promise.resolve();
    return (this.starting ??= this.start().then(() => { this.current = true; }).finally(() => { this.starting = null; }));
  }

  private async start() {
    const c = this.ctx.container!;
    // Every text setting and secret of this Worker becomes an environment variable of the API.
    const env = Object.fromEntries(Object.entries(this.env).filter((e): e is [string, string] => typeof e[1] === "string"));
    const image = c.images.api;
    const version = await digest(JSON.stringify([image, SIZE, Object.entries(env).sort()]));
    // A deploy or a changed secret doesn't restart a running container by itself. The old one ends before the new starts.
    if (c.running && (await this.ctx.storage.get("version")) !== version) await this.stop();
    if (!c.running) {
      c.start({ image, instance: SIZE, env, enableInternet: true });
      await this.ctx.storage.put("version", version);
      await c.setInactivityTimeout(STAY_UP_MS);
      c.monitor().then(() => console.warn("API stopped"), (e) => console.error("API stopped:", String(e)));
    }
    for (const end = Date.now() + START_LIMIT_MS; Date.now() < end;) {
      if (await this.healthy()) return;
      if (!c.running) throw new Error("The API stopped while starting: see its log (a required setting may be missing)");
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error("The API didn't answer in time");
  }

  private async stop() {
    const c = this.ctx.container!;
    const ended = c.monitor().catch(() => {});
    c.signal(15);
    await Promise.race([ended, new Promise((r) => setTimeout(r, STOP_LIMIT_MS))]);
    if (c.running) await c.destroy();
  }

  private async healthy() {
    try {
      const r = await this.ctx.container!.getTcpPort(PORT).fetch("http://api/healthz", { signal: AbortSignal.timeout(3000) });
      await r.body?.cancel();
      return r.ok;
    } catch { return false; }
  }

  /** Every minute (cron). */
  async keepUp() {
    await this.up();
    await this.ctx.container!.setInactivityTimeout(STAY_UP_MS);
    if (!(await this.healthy())) console.error("API is running but not answering");
  }

  async fetch(req: Request): Promise<Response> {
    try { await this.up(); }
    catch (e) {
      console.error(String(e));
      return Response.json({ code: "starting", status: 503, title: "Hourpay is starting up. Please try again in a minute" }, { status: 503, headers: { "retry-after": "30" } });
    }
    const headers = new Headers(req.headers);
    // Only Cloudflare knows who is really calling. A caller's own X-Forwarded-For would dodge the sign-in code limits.
    headers.set("x-forwarded-for", req.headers.get("cf-connecting-ip") ?? "0.0.0.0");
    headers.set("x-hourpay-country", req.headers.get("cf-ipcountry") ?? ""); // a first guess for the sign-up country picker
    headers.set("x-forwarded-proto", "https");
    const to = new URL(req.url);
    to.protocol = "http:"; // inside Cloudflare, from this object to its own container
    // Redirects (tracked links) are for the visitor, not for us to follow.
    return this.ctx.container!.getTcpPort(PORT).fetch(new Request(to, { method: req.method, headers, body: req.body, redirect: "manual", signal: req.signal }));
  }
}

async function digest(text: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
