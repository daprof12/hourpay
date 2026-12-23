/**
 * The front door on Cloudflare's free plan, which can't run containers. Static files are served before this runs; API
 * paths are passed to the Hourpay API running on another host (render.yaml). worker.ts is the paid-plan version.
 */
interface Env { API_ORIGIN?: string; EDGE_SECRET?: string }

const starting = () => Response.json(
  { code: "starting", status: 503, title: "Hourpay is starting up. Please try again in a minute" },
  { status: 503, headers: { "retry-after": "30" } });

export default {
  async fetch(req, env) {
    if (!env.API_ORIGIN || !env.EDGE_SECRET) { console.error("API_ORIGIN or EDGE_SECRET isn't set"); return starting(); }
    const from = new URL(req.url), to = new URL(from.pathname + from.search, env.API_ORIGIN);
    if (to.origin !== new URL(env.API_ORIGIN).origin) return new Response("Not found", { status: 404 }); // a path like //other.site
    const headers = new Headers(req.headers);
    // Hosts in between rewrite X-Forwarded-For, so the visitor's address travels in its own header. The API believes it
    // only with the secret, which also stops anyone calling the API's own address directly.
    headers.set("x-hourpay-visitor", req.headers.get("cf-connecting-ip") ?? "0.0.0.0");
    headers.set("x-hourpay-country", String(req.cf?.country ?? "")); // a first guess for the sign-up country picker
    headers.set("x-hourpay-edge", env.EDGE_SECRET);
    try {
      // Redirects (tracked links) are for the visitor, not for us to follow.
      return await fetch(new Request(to, { method: req.method, headers, body: req.body, redirect: "manual", signal: req.signal }));
    } catch (e) { console.error("API unreachable:", String(e)); return starting(); }
  },
  /** Every minute (cron): free hosts put a service to sleep when nobody calls, which would stop the API's timers. */
  async scheduled(_event, env) {
    if (!env.API_ORIGIN) return;
    const r = await fetch(new URL("/healthz", env.API_ORIGIN));
    await r.body?.cancel();
    if (!r.ok) console.error(`API health check: ${r.status}`);
  },
} satisfies ExportedHandler<Env>;
