import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { nearestPlace } from "../src/lib/ngLocations.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type S = { token: string; device: string };

async function call(s: S | null, method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device } : {} });
  if (res.statusCode >= 500) console.error("500", url, res.body);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
async function onboard(phone: string, device: string, name: string): Promise<S> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const r2 = await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } });
  const s = { token: JSON.parse(r2.body).accessToken, device };
  await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  await call(s, "PUT", "/v1/me", { name });
  const sess = await call(s, "POST", "/v1/liveness/sessions", { action: "onboarding" });
  await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
  return s;
}

const LEKKI = { lat: 6.4474, lng: 3.4723 };
const IKEJA = { lat: 6.6018, lng: 3.3515 };      // ~22 km from Lekki
const IBADAN = { lat: 7.3775, lng: 3.947 };      // Oyo state
const job = (pt: { lat: number; lng: number }, title: string, extra: object = {}) => ({
  category: "electrician", title, description: "Rewire a three bedroom flat and replace the distribution board.",
  lat: pt.lat, lng: pt.lng, area: "Somewhere", address: "12 Test Street, near the junction", rateKobo: 300000,
  hoursPerDay: 6, days: 1, startsAt: new Date(Date.now() + 86_400_000).toISOString(), ...extra,
});

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("location filtering", () => {
  let hirer: S, worker: S;

  it("resolves coordinates to the nearest state and city", () => {
    expect(nearestPlace(LEKKI.lat, LEKKI.lng)).toMatchObject({ state: "Lagos", city: "Lekki" });
    expect(nearestPlace(9.06, 7.49)).toMatchObject({ state: "FCT Abuja" });
    expect(nearestPlace(IBADAN.lat + 0.01, IBADAN.lng)).toMatchObject({ state: "Oyo", city: "Ibadan" });
  });

  it("posts jobs in three places, tagged with state and city", async () => {
    hirer = await onboard("08030000001", "loc-hirer-device-1", "Amaka Eze");
    await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 100_000_00 });
    for (const [pt, title, extra] of [[LEKKI, "Lekki rewiring job", {}], [IKEJA, "Ikeja rewiring job", {}], [IBADAN, "Ibadan rewiring job", { state: "Oyo", city: "Ibadan" }]] as const) {
      const r = await call(hirer, "POST", "/v1/jobs", job(pt, title, extra));
      expect(r.status).toBe(200);
      expect(r.body.state).toBeTruthy();
      expect((await call(hirer, "POST", `/v1/jobs/${r.body.id}/fund`)).status).toBe(200);
    }
    const bad = await call(hirer, "POST", "/v1/jobs", job(LEKKI, "Bad city job", { state: "Lagos", city: "Ibadan" }));
    expect(bad.status).toBe(400);
  });

  it("defaults to Near me and asks for location when none is known", async () => {
    worker = await onboard("08030000002", "loc-worker-device-1", "Bola Ade");
    const prefs = await call(worker, "GET", "/v1/me/location-prefs");
    expect(prefs.body).toMatchObject({ mode: "nearby", radiusKm: 10, areas: [] });
    const r = await call(worker, "GET", "/v1/feed");
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("location_needed");
  });

  it("Near me: radius controls what shows, nearest first", async () => {
    const near = await call(worker, "GET", `/v1/feed?lat=${LEKKI.lat}&lng=${LEKKI.lng}`);
    expect(near.body.map((j: any) => j.title)).toEqual(["Lekki rewiring job"]);
    const wide = await call(worker, "GET", `/v1/feed?lat=${LEKKI.lat}&lng=${LEKKI.lng}&radiusKm=30`);
    expect(wide.body.map((j: any) => j.title)).toEqual(["Lekki rewiring job", "Ikeja rewiring job"]);
    // The detected point is remembered, so a later request without GPS still works.
    expect((await call(worker, "GET", "/v1/feed")).status).toBe(200);
  });

  it("Choose areas: several states and cities, whole-state or single city", async () => {
    expect((await call(worker, "PUT", "/v1/me/location-prefs", { mode: "areas", radiusKm: 10, areas: [] })).status).toBe(400);
    expect((await call(worker, "PUT", "/v1/me/location-prefs", { mode: "areas", radiusKm: 10, areas: [{ state: "Narnia", city: null }] })).status).toBe(400);

    await call(worker, "PUT", "/v1/me/location-prefs", { mode: "areas", radiusKm: 10, areas: [{ state: "Lagos", city: "Ikeja" }, { state: "Oyo", city: null }] });
    const r = await call(worker, "GET", `/v1/feed?lat=${LEKKI.lat}&lng=${LEKKI.lng}`);
    expect(r.body.map((j: any) => j.title).sort()).toEqual(["Ibadan rewiring job", "Ikeja rewiring job"]);

    await call(worker, "PUT", "/v1/me/location-prefs", { mode: "areas", radiusKm: 10, areas: [{ state: "Lagos", city: null }] });
    const lagos = await call(worker, "GET", "/v1/feed");
    expect(lagos.body.map((j: any) => j.title).sort()).toEqual(["Ikeja rewiring job", "Lekki rewiring job"]);
  });

  it("hirers find verified workers near them, with rounded distance and short names", async () => {
    await call(worker, "PUT", "/v1/me/skills/electrician", { rateKobo: 350000, lat: LEKKI.lat, lng: LEKKI.lng });
    await call(worker, "PUT", "/v1/me/location-prefs", { mode: "nearby", radiusKm: 10, areas: [] });
    await call(worker, "GET", `/v1/feed?lat=${LEKKI.lat + 0.01}&lng=${LEKKI.lng}`); // worker's base is ~1.1 km north

    const near = await call(hirer, "GET", `/v1/workers/nearby?category=electrician&lat=${LEKKI.lat}&lng=${LEKKI.lng}`);
    expect(near.status).toBe(200);
    expect(near.body.workers).toHaveLength(1);
    expect(near.body.workers[0]).toMatchObject({ name: "Bola A.", city: "Lekki", state: "Lagos", rateKobo: 350000 });
    expect(near.body.workers[0].distanceM % 500).toBe(0);

    const ikeja = await call(hirer, "GET", `/v1/workers/nearby?category=electrician&lat=${IKEJA.lat}&lng=${IKEJA.lng}`);
    expect(ikeja.body.workers).toHaveLength(0);

    // A worker who opts into the hirer's city is found even though they live elsewhere.
    await call(worker, "PUT", "/v1/me/location-prefs", { mode: "areas", radiusKm: 10, areas: [{ state: "Lagos", city: "Ikeja" }] });
    const again = await call(hirer, "GET", `/v1/workers/nearby?category=electrician&lat=${IKEJA.lat}&lng=${IKEJA.lng}`);
    expect(again.body.workers).toHaveLength(1);
  });

  it("lists states and cities for the picker", async () => {
    const r = await call(null, "GET", "/v1/locations");
    expect(r.body).toHaveLength(37);
    expect(r.body.find((s: any) => s.state === "Lagos").cities).toContain("Ikeja");
  });
});
