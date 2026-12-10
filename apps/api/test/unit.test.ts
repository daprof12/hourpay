import { describe, expect, it } from "vitest";
import { requiredTier, satisfied } from "../src/modules/liveness/policy.js";
import { billableMinutes, shiftAmounts } from "../src/modules/work.js";
import { namesMatch } from "../src/modules/wallet.js";
import { normalizeNgPhone, rotatingCode, verifyRotatingCode } from "../src/lib/util.js";
import { redact } from "../src/modules/ai.js";

describe("liveness policy", () => {
  it("Large Transaction Shield: below threshold needs nothing, at/above needs NOW", () => {
    expect(requiredTier("withdrawal", { amountKobo: 49_999_00, shieldKobo: 50_000_00 })).toBe("NONE");
    expect(requiredTier("withdrawal", { amountKobo: 50_000_00, shieldKobo: 50_000_00 })).toBe("NOW");
    expect(requiredTier("withdrawal", { amountKobo: 100_00, firstWithdrawal: true })).toBe("NOW");
  });
  it("new device forces a fresh check on money and trust actions", () => {
    expect(requiredTier("withdrawal", { amountKobo: 100_00, newDevice: true })).toBe("NOW");
    expect(requiredTier("post_physical_job", { newDevice: true })).toBe("NOW");
    expect(requiredTier("clock_in", { newDevice: true })).toBe("NONE"); // QR path still allowed
  });
  it("clock-in needs NOW for high-safety or first shift with a hirer", () => {
    expect(requiredTier("clock_in", { highSafety: true })).toBe("NOW");
    expect(requiredTier("clock_in", { firstWithHirer: true })).toBe("NOW");
    expect(requiredTier("clock_in", {})).toBe("NONE");
  });
  it("freshness: device binding and age", () => {
    const now = Date.now();
    const last = { decided_at: new Date(now - 60_000), device_id: "d1", mode: "passive" };
    expect(satisfied("NOW", last, "d1", now)).toBe(true);
    expect(satisfied("NOW", last, "d2", now)).toBe(false);
    expect(satisfied("NOW_ACTIVE", last, "d1", now)).toBe(false);
    expect(satisfied("RECENT_30D", { ...last, decided_at: new Date(now - 29 * 86_400_000) }, "d2", now)).toBe(true);
    expect(satisfied("NOW", { ...last, decided_at: new Date(now - 6 * 60_000) }, "d1", now)).toBe(false);
  });
});

describe("timesheets and fees", () => {
  it("caps at agreed hours and rounds to 15 min", () => {
    const t0 = new Date("2026-12-01T09:00:00Z");
    expect(billableMinutes(t0, new Date("2026-12-01T13:07:00Z"), 6)).toBe(240);
    expect(billableMinutes(t0, new Date("2026-12-01T13:08:00Z"), 6)).toBe(255);
    expect(billableMinutes(t0, new Date("2026-12-01T18:00:00Z"), 6)).toBe(360);
  });
  it("splits fees in integer kobo", () => {
    expect(shiftAmounts(3000_00, 240)).toEqual({ gross: 12000_00, employerFee: 1200_00, workerFee: 600_00, workerNet: 11400_00, releaseTotal: 13200_00 });
    const odd = shiftAmounts(1333_33, 45);
    expect(Number.isInteger(odd.gross) && Number.isInteger(odd.workerFee)).toBe(true);
  });
});

describe("helpers", () => {
  it("normalises Nigerian numbers", () => {
    expect(normalizeNgPhone("0803 123 4567")).toBe("+2348031234567");
    expect(normalizeNgPhone("+234 803 123 4567")).toBe("+2348031234567");
    expect(() => normalizeNgPhone("12345")).toThrow();
  });
  it("matches bank account names loosely but safely", () => {
    expect(namesMatch("Tunde Adebayo", "ADEBAYO TUNDE")).toBe(true);
    expect(namesMatch("Tunde Adebayo", "ADEBAYO OLATUNDE MICHAEL")).toBe(false);
    expect(namesMatch("Tunde Adebayo", "Kemi Bello")).toBe(false);
  });
  it("rotating hirer codes verify within ±30 s only", () => {
    const t = Date.now();
    expect(verifyRotatingCode("s3cret", rotatingCode("s3cret", t), t + 20_000)).toBe(true);
    expect(verifyRotatingCode("s3cret", rotatingCode("s3cret", t), t + 120_000)).toBe(false);
  });
  it("redacts contact details before AI drafting", () => {
    expect(redact("call 08031234567 or a@b.co, NIN 12345678901")).toBe("call [phone] or [email], NIN [number]");
  });
});

import { SAFETY_WORDS } from "../src/modules/support.js";
describe("WhatsApp safety escalation", () => {
  it("escalates threats in English and Pidgin, ignores routine messages", () => {
    for (const m of ["the hirer was threatening me", "He locked me inside", "I'm scared", "dem wan kill me", "e dey follow me since", "SOS"]) {
      expect(SAFETY_WORDS.test(m), m).toBe(true);
    }
    for (const m of ["my payment hasn't shown", "how do I change my rate", "the gate code is wrong"]) {
      expect(SAFETY_WORDS.test(m), m).toBe(false);
    }
  });
});
