import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Test workers are started after this, so they draw designs with the kit fonts (see src/modules/social/fonts.ts).
process.env.FONTCONFIG_FILE ??= fileURLToPath(new URL("./assets/fonts/fonts.conf", import.meta.url));

// Every test file opens its own in-memory database and runs all migrations, in parallel; on a busy laptop
// that can take longer than vitest's 10 s default for beforeAll.
export default defineConfig({ test: { hookTimeout: 60_000, testTimeout: 20_000, env: { OTP_LIMIT_IP_10MIN: "100000", OTP_LIMIT_IP_DAY: "100000", OTP_LIMIT_GLOBAL_HOUR: "100000" } } });
