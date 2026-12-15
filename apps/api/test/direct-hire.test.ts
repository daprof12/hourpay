import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, type Db } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { config } from "../src/config.js";
import { runSweeps } from "../src/modules/work.js";
import { verifyBalances } from "../src/modules/ledger.js";

let db: Db;
let app: FastifyInstance;
const FRAME = "data:image/jpeg;base64," + Buffer.alloc(6000, 7).toString("base64");
type Session = { token: string; device: string; id: string };

async function call(s: Session | null, method: string, url: string, payload?: unknown) {
  const res = await app.inject({ method: method as any, url, payload: payload as any, headers: s ? { authorization: `Bearer ${s.token}`, "x-device-id": s.device } : {} });
  if (res.statusCode >= 500) console.error("500", url, res.body);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}
async function onboard(phone: string, device: string, name: string): Promise<Session> {
  const r1 = await call(null, "POST", "/v1/auth/otp/request", { phone });
  const r2 = JSON.parse((await app.inject({ method: "POST", url: "/v1/auth/otp/verify", payload: { phone, code: r1.body.devCode }, headers: { "x-device-id": device } })).body);
  const s = { token: r2.accessToken, device, id: r2.userId };
  await call(s, "POST", "/v1/kyc/nin", { nin: "12345678901", fullName: name });
  const sess = await call(s, "POST", "/v1/liveness/sessions", { action: "onboarding" });
  await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
  return s;
}
const site = { lat: 6.4474, lng: 3.4723 };

beforeAll(async () => {
  db = await openDb({ memory: true });
  app = await buildApp(db);
});
afterAll(async () => {
  await app.close();
  await db.close();
});

describe("direct hire from Nearby workers", () => {
  let hirer: Session, ade: Session, bisi: Session;
  const face = async (s: Session, action: string) => {
    const sess = await call(s, "POST", "/v1/liveness/sessions", { action });
    await call(s, "POST", "/v1/liveness/mock/capture", { checkId: sess.body.checkId, image: FRAME });
  };
  // Each job a day after the last: one worker can't be booked for two at the same time (availability.ts).
  let nextDay = 0;
  const job = (over: object = {}) => ({
    category: "painter", title: "Paint my bedroom", description: "One bedroom, walls only. Paint is already bought and in the room.",
    ...site, area: "Yaba", address: "5 Herbert Macaulay Way", state: "Lagos", city: "Yaba",
    rateKobo: 2500_00, hoursPerDay: 4, days: 1, startsAt: new Date(Date.now() + 5 * 3_600_000 + nextDay++ * 86_400_000).toISOString(), ...over,
  });
  const feed = async (s: Session) => (await call(s, "GET", "/v1/feed?mode=nearby&lat=6.4474&lng=3.4723")).body as any[];
  const mine = async (id: string) => (await call(hirer, "GET", "/v1/jobs/mine")).body.find((j: any) => j.id === id);
  const post = async (over: object = {}) => {
    const j = await call(hirer, "POST", "/v1/jobs", job({ inviteWorkerId: ade.id, ...over }));
    expect(j.status).toBe(200);
    expect((await call(hirer, "POST", `/v1/jobs/${j.body.id}/fund`)).body.status).toBe("live");
    return j.body.id as string;
  };

  it("checks the worker can do it before saving anything", async () => {
    hirer = await onboard("08031260001", "device-dh-hirer", "Kemi Bello");
    ade = await onboard("08031260002", "device-dh-ade", "Ade Okafor");
    bisi = await onboard("08031260003", "device-dh-bisi", "Bisi Lawal");
    await call(ade, "PUT", "/v1/me/skills/painter", { rateKobo: 2800_00, ...site });
    await call(bisi, "PUT", "/v1/me/skills/painter", { rateKobo: 2500_00, ...site });
    await call(hirer, "POST", "/v1/wallet/dev-fund", { amountKobo: 100_000_00 });
    await face(hirer, "post_physical_job");

    const card = await call(hirer, "GET", `/v1/workers/${ade.id}/hire-card`);
    expect(card.body).toMatchObject({ name: "Ade O.", acceptsCash: false, skills: [{ category: "painter", rateKobo: 2800_00 }] });
    expect((await call(hirer, "GET", `/v1/workers/${hirer.id}/hire-card`)).status).toBe(404);

    expect((await call(hirer, "POST", "/v1/jobs", job({ inviteWorkerId: ade.id, category: "plumber" }))).status).toBe(400); // not their skill
    expect((await call(hirer, "POST", "/v1/jobs", job({ inviteWorkerId: ade.id, paymentMethod: "cash" }))).status).toBe(400); // doesn't take cash
    expect((await call(hirer, "POST", "/v1/jobs", job({ inviteWorkerId: hirer.id }))).status).toBe(400);
  });

  it("only the chosen worker sees it, as a request from the hirer, and accepting books them", async () => {
    const id = await post({ headcount: 3 });
    const j = await mine(id);
    expect(j).toMatchObject({ headcount: 1, directHire: { workerId: ade.id, workerName: "Ade O." }, invite: { status: "pending", turn: "worker" }, offersWaiting: 0 });

    // Hidden from everyone else.
    expect((await feed(bisi)).some((x) => x.id === id)).toBe(false);
    expect((await call(bisi, "GET", `/v1/jobs/${id}`)).status).toBe(404);
    expect((await call(bisi, "POST", `/v1/jobs/${id}/offers`, {})).status).toBe(404);

    // First in Ade's feed, waiting on him.
    const f = await feed(ade);
    expect(f[0]).toMatchObject({ id, directHire: { workerId: ade.id }, myOffer: { yourTurn: true, round: 0 } });
    expect((await call(ade, "POST", `/v1/jobs/${id}/offers`, {})).body.code).toBe("offer_exists");

    const r = await call(ade, "POST", `/v1/offers/${f[0].myOffer.id}/respond`, { action: "accept" });
    expect(r.body.status).toBe("accepted");
    expect(await mine(id)).toMatchObject({ filled: 1, status: "filled", invite: { status: "accepted" } });
    expect((await call(hirer, "POST", `/v1/jobs/${id}/cancel`)).status).toBe(409);
  });

  it("the worker can counter, and the hirer answers as with any offer", async () => {
    const id = await post();
    const o = (await feed(ade)).find((x) => x.id === id).myOffer;
    expect((await call(ade, "POST", `/v1/offers/${o.id}/respond`, { action: "counter", rateKobo: 2700_00 })).status).toBe(200);
    expect(await mine(id)).toMatchObject({ offersWaiting: 1, invite: { status: "pending", turn: "hirer" } });
    expect((await call(hirer, "GET", "/v1/offers/waiting")).body.count).toBe(1);
    expect((await call(hirer, "POST", `/v1/offers/${o.id}/respond`, { action: "accept" })).body.status).toBe("accepted");
  });

  it("declined: the hirer can open it to everyone, or cancel for a refund", async () => {
    const id = await post();
    const o = (await feed(ade)).find((x) => x.id === id).myOffer;
    expect((await call(ade, "POST", `/v1/offers/${o.id}/respond`, { action: "decline" })).body.status).toBe("declined");
    expect(await mine(id)).toMatchObject({ invite: { status: "declined", turn: null } });
    expect((await call(bisi, "POST", `/v1/jobs/${id}/open`)).status).toBe(403);
    expect((await call(hirer, "POST", `/v1/jobs/${id}/open`)).body.ok).toBe(true);
    expect((await mine(id)).directHire).toBeNull();
    expect((await feed(bisi)).some((x) => x.id === id)).toBe(true);
    expect((await call(bisi, "POST", `/v1/jobs/${id}/offers`, {})).status).toBe(200);

    const before = (await call(hirer, "GET", "/v1/wallet")).body.availableKobo;
    const id2 = await post();
    const c = await call(hirer, "POST", `/v1/jobs/${id2}/cancel`);
    expect(c.body).toMatchObject({ status: "cancelled", refundedKobo: 11_000_00 }); // 2,500 × 4 h + 10%
    expect((await call(hirer, "GET", "/v1/wallet")).body.availableKobo).toBe(before);
    expect((await feed(ade)).some((x) => x.id === id2)).toBe(false);
    expect(await verifyBalances(db)).toEqual([]);
  });
});
