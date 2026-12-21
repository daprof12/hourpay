// Saves our Claude Code chats as readable files in docs/chat-history: one file per chat, plus an index.
//   npm run chat:save        every chat of this project
// Claude Code also runs it after each reply, for the current chat (.claude/settings.local.json).
// Only what was said is saved: no tool output. Keys, passwords and private email addresses are hidden.
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const out = join(root, "docs/chat-history");

/** Every value in our .env files that isn't a published example, whatever it looks like. */
function secretValues() {
  const read = (f) => { try { return parseEnv(readFileSync(join(root, f), "utf8")); } catch { return {}; } };
  const example = new Set(Object.values(read("apps/api/.env.example")));
  const found = new Set();
  for (const f of ["apps/api/.env", "ops/cloudflare/.env.live", ".env.production", ".env.backup"]) {
    for (const [k, v] of Object.entries(read(f))) {
      for (const part of /PHONE/.test(k) ? v.split(",") : [v]) {
        const s = part.trim();
        if (s.length >= 8 && !example.has(s) && !/^(https?:\/\/(localhost|hourpay|app\.)|\.\/)/.test(s)) found.add(s);
      }
      try { const p = decodeURIComponent(new URL(v).password); if (p.length >= 6) found.add(p); } catch { /* not an address */ }
    }
  }
  return [...found].sort((a, b) => b.length - a.length);
}
const secrets = secretValues();
const patterns = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[hidden key]"],
  [/\b(sk|pk|rk)_(test|live)_[A-Za-z0-9]{8,}|\b(test|prod|live)_(sk|pk)_[A-Za-z0-9]{8,}|\bsb_(secret|publishable)_[\w-]{8,}|\bsk-ant-[\w-]{8,}|\bFLW(SECK|PUBK)[\w-]{8,}|\bgh[pousr]_\w{20,}|\bgithub_pat_\w{20,}|\bAKIA[A-Z0-9]{16}\b|\bEAA[A-Za-z0-9]{30,}|\bAIza[\w-]{30,}|\bre_[A-Za-z0-9_]{16,}|\bTL[A-Za-z0-9]{40,}/g, "[hidden key]"],
  [/\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*/g, "[hidden token]"],
  [/(\w+:\/\/[^\s:/@]+:)[^\s@/]+@/g, "$1[hidden]@"],
  [/\b[\w.+-]+@(?!(?:[\w-]+\.)*(?:hourpay\.live|example\.com|anthropic\.com)\b)[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi, "[hidden email]"],
];
const hide = (t) => patterns.reduce((s, [re, to]) => s.replace(re, to), secrets.reduce((s, v) => s.replaceAll(v, "[hidden]"), t));

/** What the person typed, without the notes the app adds around it. */
function typed(content) {
  const parts = typeof content === "string" ? [{ type: "text", text: content }] : content;
  const pictures = parts.filter((p) => p.type === "image").length;
  let t = parts.filter((p) => p.type === "text").map((p) => p.text).join("\n\n");
  const command = /<command-name>(.*?)<\/command-name>/s.exec(t)?.[1];
  if (command) t = `${command} ${/<command-args>(.*?)<\/command-args>/s.exec(t)?.[1] ?? ""}`;
  t = t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<(launch-selected-element|artifact-view-context|preview-annotation-context)\b[^>]*>[\s\S]*?<\/\1>/g, "*(pointed at something on the screen)*")
    .replace(/<\/?pasted_content\b[^>]*>/g, "");
  return [t.trim(), pictures ? `*(${pictures} picture${pictures > 1 ? "s" : ""} attached)*` : ""].filter(Boolean).join("\n\n");
}

const pad = (n) => String(n).padStart(2, "0");
const day = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const time = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

async function save(file) {
  let title = "Chat", said = [];
  const seen = new Set();
  for await (const line of createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity })) {
    // These records run to hundreds of MB, mostly tool output: skip that before parsing.
    const titled = line.startsWith('{"type":"custom-title"');
    if (!titled && !/"type":"(user|assistant|queued_command)"/.test(line)) continue;
    if (line.startsWith('{"type":"api-request') || line.includes('"type":"tool_result"')) continue;
    let o; try { o = JSON.parse(line); } catch { continue; } // the last line may be half written
    if (titled) { title = o.customTitle || title; continue; }
    if (o.isMeta || o.isSidechain || o.isCompactSummary || seen.has(o.uuid)) continue;
    let who, text;
    if (o.type === "assistant") {
      who = "Claude";
      text = (o.message?.content ?? []).filter((p) => p.type === "text").map((p) => p.text).join("\n\n").trim();
    } else {
      const queued = o.type === "attachment" && o.attachment?.type === "queued_command" ? o.attachment : null;
      if (!queued && o.type !== "user") continue;
      const origin = (queued ?? o).origin?.kind;
      if (origin ? origin !== "human" : queued && queued.commandMode !== "prompt") continue;
      who = "You";
      text = typed(queued ? queued.prompt : o.message?.content ?? "");
    }
    if (!text) continue;
    seen.add(o.uuid);
    said.push({ who, text, at: new Date(o.timestamp) });
  }
  if (!said.length) return;

  title = hide(title).trim();
  const first = said[0].at, last = said.at(-1).at;
  const md = [`# ${title}`, "", `${day(first)} to ${day(last)} · ${said.filter((m) => m.who === "You").length} messages from you`, ""];
  let today = "", speaker = "";
  for (const m of said) {
    if (day(m.at) !== today) { today = day(m.at); speaker = ""; md.push(`## ${today}`, ""); }
    if (m.who !== speaker || m.who === "You") md.push(`### ${m.who} · ${time(m.at)}`, "");
    speaker = m.who;
    md.push(hide(m.text), "");
  }
  mkdirSync(out, { recursive: true });
  const id = basename(file, ".jsonl").slice(0, 8);
  // Keep the same file for a chat, even if its first day is read differently later (another time zone).
  const name = readdirSync(out).find((f) => f.endsWith(`-${id}.md`)) ?? `${day(first)}-${id}.md`;
  write(join(out, name), md.join("\n"));
  return name;
}

function write(path, text) {
  if (existsSync(path) && readFileSync(path, "utf8") === text) return;
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

function index() {
  const rows = readdirSync(out).filter((f) => /^\d{4}-.*\.md$/.test(f)).sort().reverse().map((f) => {
    const [title, , about] = readFileSync(join(out, f), "utf8").split("\n", 3);
    return `- [${title.slice(2)}](${f}): ${about}`;
  });
  write(join(out, "README.md"), `# Chat history\n\nOur Claude Code chats about Hourpay, newest first. Updated after every reply; \`npm run chat:save\` updates all of them.\nKeys, passwords and private email addresses are hidden. This folder stays on this computer (git ignores it).\n\n${rows.join("\n")}\n`);
}

let files;
if (process.argv.includes("--hook")) {
  // Claude Code sends the current chat's record on stdin.
  let input = ""; for await (const c of process.stdin) input += c;
  files = [JSON.parse(input).transcript_path];
} else {
  const records = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects");
  const own = root.replace(/[^A-Za-z0-9]/g, "-"); // and chats started in a folder inside this one
  files = readdirSync(records).filter((d) => d === own || d.startsWith(`${own}-`))
    .flatMap((d) => readdirSync(join(records, d)).filter((f) => f.endsWith(".jsonl")).map((f) => join(records, d, f)));
}
for (const f of files) { const name = await save(f); if (name && !process.argv.includes("--hook")) console.log(`saved docs/chat-history/${name}`); }
if (existsSync(out)) index();
