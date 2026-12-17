// Runs tsx with FONTCONFIG_FILE set before the process starts, so social designs are drawn with the kit fonts.
// Usage: node scripts/with-fonts.mjs watch src/server.ts   (the arguments go to tsx)
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const conf = fileURLToPath(new URL("../assets/fonts/fonts.conf", import.meta.url));
const tsx = createRequire(import.meta.url).resolve("tsx/cli");
const child = spawn(process.execPath, [tsx, ...process.argv.slice(2)], { stdio: "inherit", env: { FONTCONFIG_FILE: conf, ...process.env } });
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => child.kill(s));
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
