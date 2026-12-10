import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, ApiError, when } from "../api";
import { useApp } from "../App";
import { useAdminCounts } from "../AdminShell";
import { AdminPage, UserLink } from "./AdminOps";
import { fmtPhone } from "./Login";

interface Ticket { id: string; user_id: string | null; ref: string; wa_phone: string; wa_name: string | null; priority: string; status: string; last_message: string | null; user_name: string | null; kyc_level: number | null; updated_at: string }
interface Msg { id: string; direction: "in" | "out" | "system"; body: string; delivery: string; created_at: string }

export function AdminSupport() {
  const { toast } = useApp();
  const { refresh } = useAdminCounts();
  const [params] = useSearchParams();
  const [status, setStatus] = useState("open");
  const [number, setNumber] = useState("");
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [sel, setSel] = useState<Ticket | null>(null);
  const [thread, setThread] = useState<{ messages: Msg[]; windowOpen: boolean } | null>(null);
  const [body, setBody] = useState("");
  const load = () => api<Ticket[]>("GET", `/v1/admin/support/tickets?status=${status}`).then(setTickets);
  const open = (t: Ticket) => { setSel(t); api("GET", `/v1/admin/support/tickets/${t.id}/messages`).then(setThread); };
  useEffect(() => { load(); const i = setInterval(load, 10_000); return () => clearInterval(i); }, [status]);
  useEffect(() => { api("GET", "/v1/admin/settings").then((s) => setNumber(s.support.whatsappNumber)); }, []);
  // Deep link from a user's page: /admin/support?ticket=<id>
  useEffect(() => {
    const id = params.get("ticket");
    if (!id) return;
    for (const st of ["open", "closed"]) {
      api<Ticket[]>("GET", `/v1/admin/support/tickets?status=${st}`).then((l) => { const t = l.find((x) => x.id === id); if (t) { setStatus(st); open(t); } });
    }
  }, [params]);
  const setTicketStatus = async (t: Ticket, s: "close" | "reopen") => {
    await api("POST", `/v1/admin/support/tickets/${t.id}/${s}`);
    toast(s === "close" ? "Ticket closed" : "Ticket reopened");
    setSel(null);
    load();
    refresh();
  };

  async function send() {
    try {
      await api("POST", `/v1/admin/support/tickets/${sel!.id}/reply`, { body });
      setBody("");
      open(sel!);
    } catch (e) {
      toast((e as ApiError).problem?.title ?? "Couldn't send");
    }
  }

  return (
    <AdminPage title="Support inbox" sub={number ? `Messages to Hourpay on WhatsApp ${fmtPhone(number)}. Urgent safety messages are pinned to the top.` : undefined}
      actions={<div className="seg" role="group" aria-label="Status">
          {["open", "closed"].map((s) => <button key={s} aria-pressed={status === s} onClick={() => setStatus(s)}>{s}</button>)}
        </div>}>
      <div className="inbox">
        <ul className="tickets">
          {tickets.length === 0 && <li className="muted">No {status} tickets.</li>}
          {tickets.map((t) => (
            <li key={t.id}>
              <button className={sel?.id === t.id ? "on" : ""} onClick={() => open(t)}>
                <span className="row-between"><b>{t.user_name ?? t.wa_name ?? `+${t.wa_phone}`}</b>{t.priority === "urgent" && <span className="stamp danger">Safety</span>}</span>
                <span className="mono small">{t.ref} · {when(t.updated_at)}</span>
                <span className="muted small clamp">{t.last_message}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="thread card">
          {!sel && <p className="muted">Select a ticket.</p>}
          {sel && thread && (
            <>
              <div className="row-between">
                <div><h3>{sel.user_id ? <UserLink id={sel.user_id} name={sel.user_name ?? sel.wa_name} /> : sel.wa_name ?? "Not on Hourpay"}</h3><p className="mono small"><a href={`https://wa.me/${sel.wa_phone}`} target="_blank" rel="noopener noreferrer">{fmtPhone("+" + sel.wa_phone)}</a> · {sel.ref} {sel.kyc_level != null && `· Level ${sel.kyc_level}`}</p></div>
                {sel.status === "open"
                  ? <button className="btn ghost" onClick={() => setTicketStatus(sel, "close")}>Close</button>
                  : <button className="btn ghost" onClick={() => setTicketStatus(sel, "reopen")}>Reopen</button>}
              </div>
              <ol className="msgs">
                {thread.messages.map((m) => (
                  <li key={m.id} className={m.direction}><p>{m.body}</p><span className="small muted">{when(m.created_at)}{m.direction === "out" ? ` · ${m.delivery}` : ""}</span></li>
                ))}
              </ol>
              {thread.windowOpen ? (
                <div className="row"><textarea className="input grow" rows={2} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Reply on WhatsApp…" /><button className="btn primary" disabled={!body.trim()} onClick={send}>Send</button></div>
              ) : <p className="banner warn small">The 24-hour WhatsApp window is closed. Only an approved template message can be sent now.</p>}
            </>
          )}
        </div>
      </div>
    </AdminPage>
  );
}
