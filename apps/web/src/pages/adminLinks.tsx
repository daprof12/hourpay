import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, cachedGet, getAdminCountry, naira, RegionWord, regionWord, when } from "../api";

/** Shared by the admin lists and detail pages: labels, and where each kind of record opens. */
export const SHIFT_LABEL: Record<string, string> = {
  scheduled: "Scheduled", arrived: "At the door", in_progress: "On shift", awaiting_approval: "Awaiting approval", disputed: "Disputed",
  approved: "Paid", left_safely: "Left safely", handshake_failed: "Not admitted", voided: "Not paid", cancelled: "Cancelled", no_show: "No-show",
};
export const SAFETY_LABEL: Record<string, string> = {
  sos: "SOS pressed", whatsapp_sos: "Safety words on WhatsApp", leave_safely: "Left safely", handshake_mismatch: "Wrong person at the door", handshake_timeout: "Door Handshake timed out",
  checkin_missed: "No answer to \"Are you safe?\"", checkin_answered: "Answered the safety check",
};
export const ENTRY_LABEL: Record<string, string> = {
  commission_payment: "Commission paid", direct_settlement: "Cash/transfer day", job_funding: "Job funded", engagement_escrow: "Worker confirmed", shift_release: "Shift paid", escrow_refund: "Escrow refunded", withdrawal: "Withdrawal",
  payout_settled: "Payout settled", payout_reversed: "Payout failed, returned", funding: "Wallet top-up", assessment_fee: "Assessment fee paid",
  assessment_refund: "Assessment refunded", assessment_settled: "Assessment settled", training_payment: "Course fee paid", training_payout: "Course paid to provider", training_refund: "Course refunded",
};
/** "+₦1,000" / "−₦1,000" */
export const signedNaira = (k: number, country?: string) => (k < 0 ? `−${naira(-k, { country })}` : `+${naira(k, { country })}`);
export const entryLabel = (kind: string) => ENTRY_LABEL[kind] ?? kind.replace(/_/g, " ");

const isId = (s?: string | null) => !!s && /^[0-9a-f-]{36}$/i.test(s);

/** The record a ledger entry is about. */
export function refLink(refType?: string | null, refId?: string | null): string | null {
  if (!refType) return null;
  switch (refType) {
    case "job": return isId(refId) ? `/admin/jobs/${refId}` : null;
    case "shift": return isId(refId) ? `/admin/shifts/${refId}` : null;
    case "withdrawal": return isId(refId) ? `/admin/payouts/${refId}` : null;
    case "user": return isId(refId) ? `/admin/users/${refId}` : null;
    case "assessment": return "/admin/vetting";
    case "enrollment": return "/admin/training";
    default: return null;
  }
}
export const REF_LABEL: Record<string, string> = { job: "Job", shift: "Visit", withdrawal: "Payout", user: "User", assessment: "Assessment", enrollment: "Course", engagement: "Booking", deposit: "Deposit" };

/** The record an audit entry is about, from its action ("job.remove" → that job). */
export function auditLink(action: string, target?: string | null): string | null {
  const [area, verb] = action.split(".");
  const id = isId(target) ? (target as string) : null;
  switch (area) {
    case "user": case "avatar": case "role": case "vetting": return id && `/admin/users/${id}`;
    case "job": return id && `/admin/jobs/${id}`;
    case "dispute": case "shift": return id && `/admin/shifts/${id}`;
    case "payout": return id && `/admin/payouts/${id}`;
    case "safety": return id && `/admin/safety/${id}`;
    case "support": return id ? `/admin/support?ticket=${id}` : "/admin/support";
    case "settings": return "/admin/settings";
    case "custom": return "/admin/custom-requests";
    case "skill": return "/admin/skills";
    case "assessment": return "/admin/vetting";
    case "centre": return "/admin/centres";
    case "program": case "enrolment": return "/admin/training";
    case "business": return "/admin/businesses";
    case "crm": return id && verb?.startsWith("contact") ? `/admin/crm/contacts/${id}` : "/admin/crm";
    case "social": case "growth": return "/admin/social";
    default: return null;
  }
}

/** A list row that opens a record: the whole row is the link, with a chevron. */
export function RowLink({ to, children, className }: { to: string | null | undefined; children: ReactNode; className?: string }) {
  if (!to) return <li className={className}>{children}</li>;
  return (
    <li className={`row-link-li ${className ?? ""}`}>
      <Link to={to} className="row-link">{children}<span className="chev" aria-hidden="true">›</span></Link>
    </li>
  );
}

interface Entry { id: string; kind: string; memo: string | null; at: string; amountKobo: number }
interface Hist { id: number; action: string; target: string; detail: any; at: string; actor: string | null }

/** Ledger entries, each opening its detail. `signed`: amounts as seen from one wallet (+ in, − out). */
export function LedgerList({ entries, empty = "No money moved yet.", signed = false, country }: { entries: Entry[]; empty?: string; signed?: boolean; country?: string }) {
  if (!entries.length) return <p className="muted small">{empty}</p>;
  return (
    <ul className="ledger">
      {entries.map((e) => (
        <RowLink key={e.id} to={`/admin/ledger/${e.id}`}>
          <div><b>{entryLabel(e.kind)}</b><span className="small muted">{e.memo ? `${e.memo} · ` : ""}{when(e.at)}</span></div>
          <span className={`mono ${signed ? (e.amountKobo < 0 ? "danger-text" : "ok-text") : ""}`}>{signed ? signedNaira(e.amountKobo, country) : naira(e.amountKobo, { country })}</span>
        </RowLink>
      ))}
    </ul>
  );
}
/** Staff actions, each opening the record it was about. */
export function HistoryList({ items, empty = "No staff actions recorded." }: { items: Hist[]; empty?: string }) {
  if (!items.length) return <p className="muted small">{empty}</p>;
  return (
    <ul className="ledger">
      {items.map((h) => (
        <RowLink key={h.id} to={auditLink(h.action, h.target)}>
          <div><b className="mono small">{h.action}</b>
            <span className="small muted">{h.actor ?? "System"} · {when(h.at)}{h.detail?.reason ? ` · "${h.detail.reason}"` : h.detail?.note ? ` · "${h.detail.note}"` : ""}</span></div>
        </RowLink>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- Places (state / city filters)
export interface StatePlaces { state: string; cities: string[] }
let placesCache: Promise<StatePlaces[]> | null = null;
/** Nigeria's states and the cities Hourpay knows, loaded once. */
export const loadPlaces = () => cachedGet<StatePlaces[]>("/v1/locations");
export function usePlaces() {
  const [places, setPlaces] = useState<StatePlaces[]>([]);
  useEffect(() => { loadPlaces().then(setPlaces).catch(() => {}); }, []);
  return places;
}

/** How we know where a user is, for staff. */
export const PLACE_SOURCE: Record<string, string> = {
  gps: "from their phone's location", skill: "where they offer work", job: "where they post jobs", chosen: "areas they chose",
};
export const placeText = (p: { state: string; city?: string | null } | null | undefined) => (p ? [p.city, p.state].filter(Boolean).join(", ") : "");

/** State then city pickers; the city list follows the state. Empty value = all. */
export function PlaceFilter({ state, city, onChange, allLabel = `All ${regionWord()}s` }: {
  state: string; city: string; onChange: (state: string, city: string) => void; allLabel?: string;
}) {
  const places = usePlaces();
  const country = getAdminCountry();
  if (country && country !== "NG" && country !== "GH") return null; // only Nigeria's and Ghana's places are known so far
  const cities = places.find((p) => p.state === state)?.cities ?? [];
  return (
    <>
      <select className="input auto" value={state} onChange={(e) => onChange(e.target.value, "")} aria-label={RegionWord()}>
        <option value="">{allLabel}</option>
        {places.map((p) => <option key={p.state} value={p.state}>{p.state}</option>)}
      </select>
      {state && (
        <select className="input auto" value={city} onChange={(e) => onChange(state, e.target.value)} aria-label="City">
          <option value="">All of {state}</option>
          {cities.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      )}
    </>
  );
}
