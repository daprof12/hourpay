import { defineConfig } from "vitest/config";

// Every test file opens its own in-memory database and runs all migrations, in parallel; on a busy laptop
// that can take longer than vitest's 10 s default for beforeAll.
export default defineConfig({ test: { hookTimeout: 60_000, env: { OTP_LIMIT_IP_10MIN: "100000", OTP_LIMIT_IP_DAY: "100000", OTP_LIMIT_GLOBAL_HOUR: "100000" } } });
