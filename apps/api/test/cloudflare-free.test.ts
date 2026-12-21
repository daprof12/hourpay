import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

// The free-plan front door (ops/cloudflare/free.ts) and the API behind it, which must only believe that front door.
vi.hoisted(() => { process.env.EDGE_SECRET = "edge-secret-for-tests"; process.env.TRUST_PROXY_HOPS = "1"; });
const { openDb } = await import("../src/db.js");
const { buildApp } = await import("../src/app.js");
const door = ((await import(fileURLToPath(new URL("../../../ops/cloudflare/free.ts", import.meta.url)))) as any).default;
const env = { API_ORIGIN: "https://api.example.com", EDGE_SECRET: "edge-secret-for-tests" };
afterEach(() => { vi.unstubAllGlobals(); });

describe("Cloudflare front door, free plan", () => {
  it("passes a request to the API with the real visitor address, and leaves redirects to the browser", async () => {
    let seen!: Request;
    vi.stubGlobal("fetch", async (r: Request) => { seen = r; return new Response(null, { status: 302, headers: { location: "/jobs" } }); });
    const r = await door.fetch(new Request("https://hourpay.live/s/abc?x=1", { headers: { "cf-connecting-ip": "102.89.1.1", "x-hourpay-visitor": "1.2.3.4" } }), env);
    expect(r.status).toBe(302);
    expect(seen.url).toBe("https://api.example.com/s/abc?x=1");
    expect(seen.redirect).toBe("manual");
    expect(seen.headers.get("x-hourpay-visitor")).toBe("102.89.1.1");
  });

  it("never sends a request, or the secret, to another site", async () => {
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    expect((await door.fetch(new Request("https://hourpay.live//evil.example/v1/x"), env)).status).toBe(404);
    expect(f).not.toHaveBeenCalled();
  });

  it("says it's starting when the API has no address yet or can't be reached", async () => {
    vi.stubGlobal("fetch", async () => { throw new Error("down"); });
    for (const e of [{}, { ...env, API_ORIGIN: "" }, env]) expect((await door.fetch(new Request("https://hourpay.live/v1/jobs"), e)).status).toBe(503);
  });
});

describe("The API behind it", () => {
  it("refuses callers that skip the front door, except health checks, and can't be told a false address", async () => {
    const app = await buildApp(await openDb({ memory: true }));
    app.get("/test-ip", async (req) => req.ip);
    const get = (url: string, headers = {}) => app.inject({ method: "GET", url, headers });
    expect((await get("/healthz")).statusCode).toBe(200);
    expect((await get("/test-ip", { "x-hourpay-visitor": "1.2.3.4" })).statusCode).toBe(403);
    expect((await get("/test-ip", { "x-hourpay-visitor": "1.2.3.4", "x-hourpay-edge": "wrong" })).statusCode).toBe(403);
    const ok = await get("/test-ip", { "x-hourpay-visitor": "102.89.1.1", "x-hourpay-edge": env.EDGE_SECRET, "x-forwarded-for": "9.9.9.9, 8.8.8.8" });
    expect(ok.body).toBe("102.89.1.1");
    await app.close();
  });
});
