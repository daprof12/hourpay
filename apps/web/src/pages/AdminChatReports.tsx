import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Loading } from "../Loading";
import { api, when } from "../api";
import { useApp } from "../App";
import { useAdminCounts } from "../AdminShell";
import { fmtPhone } from "./Login";
import { AdminPage, ReasonSheet, UserLink } from "./AdminOps";

interface Report {
  id: string; reason: string; note: string | null; status: "open" | "reviewed"; createdAt: string;
  job: { id: string; title: string; area: string } | null; booked: boolean;
  reporter: { id: string; name: string; phone: string };
  reported: { id: string; name: string; phone: string; status: string; role: "worker" | "hirer"; priorReports: number; distinctReporters: number };
  outcome: "no_action" | "warned" | "suspended" | null; resolution: string | null; handledBy: string | null; handledAt: string | null;
  messages: { from: "reporter" | "reported" | "hourpay"; body: string; masked: boolean; at: string }[];
}

const REASON: Record<string, string> = {
  harassment: "Harassment or insults", unsafe: "Unsafe place or request", payment_pressure: "Pressure to pay outside Hourpay",
  discrimination: "Discrimination", fraud: "Scam or fraud", other: "Something else",
};
const OUTCOME: Record<string, { label: string; cta: string; body: string; danger?: boolean; stamp: string }> = {
  no_action: { label: "No action", cta: "Close with no action", stamp: "pending", body: "Nothing broke the rules. The reporter is told it was reviewed and can keep them blocked." },
  warned: { label: "Warned", cta: "Send warning", stamp: "pending", body: "They get a warning by SMS and in the app. The reporter is told action was taken." },
  suspended: { label: "Suspended", cta: "Suspend account", danger: true, stamp: "danger", body: "The account is suspended and signed out everywhere. All their open reports close with this decision. Reinstate from their account page if needed." },
};

export function AdminChatReports() {
  const { toast } = useApp();
  const { refresh } = useAdminCounts();
  const [status, setStatus] = useState<"open" | "reviewed">("open");
  const [list, setList] = useState<Report[] | null>(null);
  const [decide, setDecide] = useState<{ r: Report; outcome: keyof typeof OUTCOME } | null>(null);
  const load = () => api<Report[]>("GET", `/v1/admin/chat-reports?status=${status}`).then(setList);
  useEffect(() => { setList(null); load(); const t = setInterval(load, 30_000); return () => clearInterval(t); }, [status]);

  return (
    <AdminPage title="Chat reports" sub="People reported from chat. Read the conversation, check their history, then decide. Oldest first; aim to finish within 24 hours.">
      <div className="seg nocap" role="group" aria-label="Show">
        {([["open", "Needs review"], ["reviewed", "Reviewed"]] as const).map(([v, l]) => <button key={v} aria-pressed={status === v} onClick={() => setStatus(v)}>{l}</button>)}
      </div>
      {list === null ? <Loading as="cards" /> : list.length === 0 ? (
        <div className="empty"><h3>{status === "open" ? "No reports to review" : "No reviewed reports yet"}</h3><p className="muted small">Reports from Messages land here.</p></div>
      ) : list.map((r) => {
        const repeat = r.reported.distinctReporters > 1 || r.reported.priorReports > 0;
        const urgent = ["unsafe", "fraud"].includes(r.reason) || r.reported.distinctReporters > 1;
        return (
          <div key={r.id} className={`card stack ${status === "open" && urgent ? "alert-card" : ""}`}>
            <div className="row-between">
              <div>
                <b>{REASON[r.reason] ?? r.reason}</b>
                <div className="small muted">{when(r.createdAt)}{r.job && <> · "{r.job.title}", {r.job.area}</>} · {r.booked ? "booked" : "before booking"}</div>
              </div>
              {r.outcome ? <span className={`stamp ${OUTCOME[r.outcome].stamp}`}>{OUTCOME[r.outcome].label}</span> : <span className="stamp danger">New</span>}
            </div>
            <div className="report-people small">
              <div><span className="lbl">Reported ({r.reported.role})</span> <UserLink id={r.reported.id} name={r.reported.name} phone={r.reported.phone} />
                {r.reported.status !== "active" && <> <span className="stamp danger">{r.reported.status}</span></>}
                <div className={repeat ? "warn-text" : "muted"}>{r.reported.priorReports === 0 ? "First report about them" : `${r.reported.priorReports} other report${r.reported.priorReports === 1 ? "" : "s"} · from ${r.reported.distinctReporters} ${r.reported.distinctReporters === 1 ? "person" : "different people"}`}</div>
              </div>
              <div><span className="lbl">Reported by</span> <UserLink id={r.reporter.id} name={r.reporter.name} phone={r.reporter.phone} />
                <div><a className="mono" href={`tel:${r.reporter.phone}`}>Call {fmtPhone(r.reporter.phone)}</a></div>
              </div>
            </div>
            {r.note && <p className="quote small">"{r.note}"</p>}
            <details open={status === "open"}>
              <summary className="small">Conversation ({r.messages.length} latest message{r.messages.length === 1 ? "" : "s"})</summary>
              <div className="report-chat">
                {r.messages.length === 0 && <p className="muted small">No messages.</p>}
                {r.messages.map((m, i) => (
                  <div key={i} className={`report-msg ${m.from}`}>
                    <span className="who">{m.from === "reported" ? r.reported.name : m.from === "reporter" ? r.reporter.name : "Hourpay"}</span>
                    <span className="prewrap">{m.body}</span>
                    <span className="muted">{when(m.at)}{m.masked ? " · contact hidden" : ""}</span>
                  </div>
                ))}
              </div>
            </details>
            {r.status === "reviewed" ? (
              <p className="small muted">{OUTCOME[r.outcome ?? "no_action"].label} by {r.handledBy ?? "staff"} · {r.handledAt && when(r.handledAt)}{r.resolution && <> · "{r.resolution}"</>}</p>
            ) : (
              <div className="row wrap">
                <button className="btn secondary sm" onClick={() => setDecide({ r, outcome: "no_action" })}>No action</button>
                <button className="btn secondary sm" onClick={() => setDecide({ r, outcome: "warned" })}>Warn</button>
                <button className="btn danger sm" onClick={() => setDecide({ r, outcome: "suspended" })} disabled={r.reported.status !== "active"}>Suspend</button>
                <Link className="btn ghost sm" to={`/admin/users/${r.reported.id}`}>Open account</Link>
              </div>
            )}
          </div>
        );
      })}
      {decide && (
        <ReasonSheet
          title={`${OUTCOME[decide.outcome].cta}: ${decide.r.reported.name}`}
          body={<p className="muted small">{OUTCOME[decide.outcome].body}</p>}
          cta={OUTCOME[decide.outcome].cta} danger={OUTCOME[decide.outcome].danger}
          placeholder="What you found in the chat and why you decided this"
          onClose={() => setDecide(null)}
          onConfirm={async (note) => {
            const res = await api<{ closed: number }>("POST", `/v1/admin/chat-reports/${decide.r.id}/review`, { outcome: decide.outcome, note });
            toast(res.closed > 1 ? `Done. ${res.closed} reports about ${decide.r.reported.name} closed` : "Done");
            load(); refresh();
          }} />
      )}
    </AdminPage>
  );
}
