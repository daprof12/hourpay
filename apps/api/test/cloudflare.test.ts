import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The Cloudflare front door (ops/cloudflare/worker.ts) with a pretend container.
vi.mock("cloudflare:workers", () => ({ DurableObject: class { constructor(public ctx: any, public env: any) {} } }));
const file = fileURLToPath(new URL("../../../ops/cloudflare/worker.ts", import.meta.url));
const { HourpayApi } = (await import(file)) as any;

let store: Map<string, any>, log: string[];
let c: any, seen: Request[], starts: any[], healthy: boolean;
beforeEach(() => {
  seen = []; starts = []; healthy = true; store = new Map(); log = [];
  let ended = () => {};
  c = {
    running: false, images: { api: "img@1" },
    start(o: any) { expect(c.running).toBe(false); log.push(`start ${o.image}`); starts.push(o); c.running = true; },
    monitor: () => new Promise<void>((r) => { ended = r; }),
    signal(n: number) { log.push(`signal ${n}`); c.running = false; ended(); },
    destroy: async () => { c.running = false; },
    setInactivityTimeout: vi.fn(async () => {}),
    getTcpPort: (port: number) => ({ fetch: async (input: any, init?: any) => {
      expect(port).toBe(4000);
      const r = new Request(input, init);
      if (r.url.endsWith("/healthz")) return new Response("ok", { status: healthy ? 200 : 500 });
      seen.push(r);
      return new Response(null, { status: 302, headers: { location: "https://hourpay.live/jobs" } });
    } }),
  };
});
const make = (secret = "s") => new HourpayApi(
  { container: c, storage: { get: async (k: string) => store.get(k), put: async (k: string, v: any) => void store.set(k, v) } },
  { JWT_SECRET: secret, WEB_ORIGIN: "https://hourpay.live", API: {}, ASSETS: {} });

describe("Cloudflare front door", () => {
  it("starts one API however many people arrive at once, with the Worker's settings and secrets only", async () => {
    const o = make();
    await Promise.all([1, 2, 3].map(() => o.fetch(new Request("https://hourpay.live/v1/jobs"))));
    expect(starts).toEqual([{ image: "img@1", instance: "basic", env: { JWT_SECRET: "s", WEB_ORIGIN: "https://hourpay.live" }, enableInternet: true }]);
    expect(seen).toHaveLength(3);
  });

  it("passes the real visitor address, not one the caller made up, and leaves redirects to the browser", async () => {
    const r = await make().fetch(new Request("https://hourpay.live/s/abc123?x=1", { headers: { "x-forwarded-for": "1.2.3.4", "cf-connecting-ip": "102.89.1.1", "x-device-id": "d" } }));
    expect(r.status).toBe(302);
    expect(seen[0].url).toBe("http://hourpay.live/s/abc123?x=1");
    expect(seen[0].redirect).toBe("manual");
    expect(Object.fromEntries(seen[0].headers)).toMatchObject({ "x-forwarded-for": "102.89.1.1", "x-forwarded-proto": "https", "x-device-id": "d" });
  });

  it("is started again by the every-minute check after its machine restarts", async () => {
    const o = make();
    await o.keepUp(); c.running = false; await o.keepUp(); await o.keepUp();
    expect(starts).toHaveLength(2);
  });

  it("after a deploy or a changed secret, ends the old API before starting the new one; otherwise leaves it running", async () => {
    await make().keepUp();
    await make().keepUp(); // only the Worker restarted: same version
    expect(log).toEqual(["start img@1"]);
    c.images.api = "img@2";
    await make().keepUp();
    await make("changed").keepUp();
    expect(log).toEqual(["start img@1", "signal 15", "start img@2", "signal 15", "start img@2"]);
  });

  it("says it's starting when the API can't come up, and tries again next time", async () => {
    const o = make(), start = c.start;
    c.start = (x: any) => { starts.push(x); healthy = false; }; // stops at once, e.g. a setting is missing
    const r = await o.fetch(new Request("https://hourpay.live/v1/jobs"));
    expect(r.status).toBe(503);
    expect((await r.json()).code).toBe("starting");
    c.start = start; healthy = true;
    expect((await o.fetch(new Request("https://hourpay.live/v1/jobs"))).status).toBe(302);
  });
});
