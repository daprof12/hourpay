import { api } from "./api";

// Where someone first came from (the utm tags on tracked social, ad and CRM links), kept on this device until they
// have an account, then sent once. First touch wins; nothing personal is stored.
const KEY = "hp_utm";
export interface Acquisition { source?: string; medium?: string; campaign?: string; content?: string; at?: string }

/** Call on every page load: keeps the first utm tags seen (for 30 days). */
export function captureAcquisition(search = window.location.search) {
  try {
    const q = new URLSearchParams(search);
    const a: Acquisition = { source: q.get("utm_source") ?? undefined, medium: q.get("utm_medium") ?? undefined, campaign: q.get("utm_campaign") ?? undefined, content: q.get("utm_content") ?? undefined };
    const cur = readAcquisition();
    if ((a.source || a.campaign) && !cur) localStorage.setItem(KEY, JSON.stringify({ ...a, at: new Date().toISOString() }));
  } catch { /* storage off */ }
}

export function readAcquisition(): Acquisition | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as (Acquisition & { sent?: boolean }) | null;
    if (!v || (v.at && Date.now() - Date.parse(v.at) > 30 * 86_400_000)) return null;
    return v;
  } catch { return null; }
}

/** After sign-in: send it once (the server keeps it only for new accounts without one). */
export async function sendAcquisition() {
  const v = readAcquisition() as (Acquisition & { sent?: boolean }) | null;
  if (!v || v.sent) return;
  try {
    await api("POST", "/v1/me/acquisition", { source: v.source, medium: v.medium, campaign: v.campaign, content: v.content, at: v.at });
    localStorage.setItem(KEY, JSON.stringify({ ...v, sent: true }));
  } catch { /* try again next load */ }
}
