import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Loading } from "../Loading";
import { api, ApiError } from "../api";
import { useApp } from "../App";
import { Avatar } from "../Avatar";
import { BackButton } from "../Back";

interface ConversationRow {
  id: string;
  kind: "job" | "alerts";
  job: { id: string; title: string } | null;
  other: { id: string | null; name: string; avatarUrl: string | null; role: "hirer" | "worker" | "hourpay" };
  booked: boolean;
  unread: number;
  last: { body: string; at: string; mine: boolean } | null;
}
interface Message { id: string; mine: boolean; fromHourpay: boolean; body: string; masked: boolean; link: string | null; at: string }
interface Thread {
  id: string;
  kind: "job" | "alerts";
  job: { id: string; title: string; status: string } | null;
  other: ConversationRow["other"];
  booked: boolean;
  engagementId: string | null;
  role: "hirer" | "worker";
  blocked: { byMe: boolean; byThem: boolean };
  otherReadAt: string | null;
  messages: Message[];
}

/** "now", "5 min", "14:20", "Tue", "3 Dec" */
export function ago(iso: string) {
  const d = new Date(iso), s = (Date.now() - d.getTime()) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (d.toDateString() === new Date().toDateString()) return d.toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (s < 6 * 86400) return d.toLocaleDateString("en-NG", { weekday: "short" });
  return d.toLocaleDateString("en-NG", { day: "numeric", month: "short" });
}
const ping = () => window.dispatchEvent(new Event("hp:inbox"));

/** Masked call for a booked job: Hourpay rings your phone and connects the other person; neither sees the other's number. */
export function CallButton({ engagementId, name, className = "btn secondary sm", compact }: { engagementId: string; name: string; className?: string; compact?: boolean }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className={compact ? `${className} contact-btn` : className} disabled={busy} aria-label={`Call ${name}`} title={`Call ${name}`} onClick={async (e) => {
      e.preventDefault(); e.stopPropagation();
      if (!window.confirm(`Call ${name}? Hourpay rings your phone first, then connects you. Your numbers stay private.`)) return;
      setBusy(true);
      try { const r = await api<{ message: string }>("POST", `/v1/engagements/${engagementId}/call`); toast(r.message); }
      catch (err) { toast((err as ApiError).problem?.title ?? "Couldn't start the call"); }
      finally { setBusy(false); }
    }}>
      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" /></svg>
      <span className="btn-label">{busy ? "Calling…" : "Call"}</span>
    </button>
  );
}

/** "Message" button on an offer, a job or a booking: opens (or finds) the chat for that job. */
export function MessageButton({ jobId, workerId, label = "Message", name, className = "btn secondary sm", compact }: { jobId: string; workerId?: string; label?: string; name?: string; className?: string; compact?: boolean }) {
  const nav = useNavigate();
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className={compact ? `${className} contact-btn` : className} disabled={busy} aria-label={name ? `Message ${name}` : undefined} title={name ? `Message ${name}` : undefined} onClick={async (e) => {
      e.preventDefault(); e.stopPropagation();
      setBusy(true);
      try { const r = await api<{ id: string }>("POST", "/v1/conversations", workerId ? { jobId, workerId } : { jobId }); nav(`/messages/${r.id}`); }
      catch (err) { toast((err as ApiError).problem?.title ?? "Couldn't open the chat"); }
      finally { setBusy(false); }
    }}>
      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" /></svg>
      <span className="btn-label">{busy ? "Opening…" : label}</span>
    </button>
  );
}

export function Messages() {
  const { mode } = useApp();
  const [rows, setRows] = useState<ConversationRow[] | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let live = true;
    const load = () => api<ConversationRow[]>("GET", "/v1/conversations").then((r) => live && setRows(r)).catch((e) => setErr((e as ApiError).problem?.title ?? "Couldn't load messages"));
    load();
    const t = setInterval(load, 10_000);
    window.addEventListener("hp:inbox", load);
    return () => { live = false; clearInterval(t); window.removeEventListener("hp:inbox", load); };
  }, []);
  const chats = rows?.filter((r) => r.kind === "job") ?? [];
  const alerts = rows?.find((r) => r.kind === "alerts");
  return (
    <section>
      <div className="page-head">
        <h1>Messages</h1>
        <Link className="btn ghost sm" to="/notifications">Notifications</Link>
      </div>
      {err && <p className="err">{err}</p>}
      {!rows && !err && <Loading as="list" n={5} />}
      {mode === "work" && (
        <Link to={alerts ? `/messages/${alerts.id}` : "/messages/hourpay"} className="chat-row plain hourpay">
          <span className="chat-avatar hp" aria-hidden="true">H</span>
          <span className="grow">
            <span className="row-between"><b>Hourpay job alerts</b>{alerts?.last && <span className="muted small">{ago(alerts.last.at)}</span>}</span>
            <span className="muted small clamp">{alerts?.last ? alerts.last.body.split("\n")[0] : "New jobs in your skills are posted here when you turn on alerts by chat."}</span>
          </span>
          {!!alerts?.unread && <b className="count-badge" aria-label={`${alerts.unread} unread`}>{alerts.unread}</b>}
        </Link>
      )}
      {rows && chats.length === 0 && (
        <div className="empty">
          <h3>No chats yet</h3>
          <p className="muted">{mode === "work"
            ? "A chat with the hirer opens once you make an offer on a job. Ask questions, agree on details, and keep everything in one safe place."
            : "A chat with a worker opens once they make an offer on your job, or you send them a request. Tap Message on any offer."}</p>
        </div>
      )}
      <div className="chat-list">
        {chats.map((c) => (
          <Link key={c.id} to={`/messages/${c.id}`} className={`chat-row plain ${c.unread ? "unread" : ""}`}>
            <Avatar name={c.other.name} url={c.other.avatarUrl} />
            <span className="grow">
              <span className="row-between"><b>{c.other.name}</b>{c.last && <span className="muted small">{ago(c.last.at)}</span>}</span>
              <span className="small">{c.job?.title}{c.booked && <> · <span className="ok-text">Booked</span></>}</span>
              <span className="muted small clamp">{c.last ? `${c.last.mine ? "You: " : ""}${c.last.body}` : "No messages yet. Say hello."}</span>
            </span>
            {!!c.unread && <b className="count-badge" aria-label={`${c.unread} unread`}>{c.unread}</b>}
          </Link>
        ))}
      </div>
    </section>
  );
}

const REASONS: [string, string][] = [
  ["harassment", "Harassment or insults"],
  ["unsafe", "Unsafe place or request"],
  ["payment_pressure", "Pressure to pay or be paid outside Hourpay"],
  ["discrimination", "Discrimination"],
  ["fraud", "Scam or fraud"],
  ["other", "Something else"],
];

export function ThreadPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const { toast } = useApp();
  const [t, setT] = useState<Thread | null>(null);
  const [err, setErr] = useState("");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [report, setReport] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const last = useRef<string | null>(null);

  // /messages/hourpay: find or make the alerts thread, then go to it.
  useEffect(() => {
    if (id !== "hourpay") return;
    api<{ id: string }>("POST", "/v1/conversations/hourpay").then((r) => nav(`/messages/${r.id}`, { replace: true })).catch(() => setErr("Couldn't open alerts"));
  }, [id, nav]);

  useEffect(() => {
    if (!id || id === "hourpay") return;
    let live = true;
    last.current = null;
    setT(null);
    const load = async (full = false) => {
      try {
        const after = !full && last.current ? `?after=${encodeURIComponent(last.current)}` : "";
        const r = await api<Thread>("GET", `/v1/conversations/${id}${after}`);
        if (!live) return;
        const fresh = r.messages;
        setT((old) => (old && after ? { ...r, messages: [...old.messages, ...fresh.filter((m) => !old.messages.some((o) => o.id === m.id))] } : r));
        if (fresh.length) {
          last.current = fresh[fresh.length - 1].at;
          await api("POST", `/v1/conversations/${id}/read`).catch(() => {});
          ping();
        }
      } catch (e) {
        if (live) setErr((e as ApiError).problem?.title ?? "Couldn't load this chat");
      }
    };
    load(true);
    const timer = setInterval(() => !document.hidden && load(), 4000);
    return () => { live = false; clearInterval(timer); };
  }, [id]);

  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [t?.messages.length]);

  if (err) return <section><BackButton to="/messages" /><p className="err">{err}</p></section>;
  if (!t) return <section><BackButton to="/messages" /><Loading as="chat" /></section>;

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body) return;
    setSending(true);
    try {
      const r = await api<{ id: string; at: string; body: string; masked: boolean; notice: string | null }>("POST", `/v1/conversations/${t!.id}/messages`, { body });
      setT((o) => o && ({ ...o, messages: [...o.messages, { id: r.id, mine: true, fromHourpay: false, body: r.body, masked: r.masked, link: null, at: r.at }] }));
      last.current = r.at;
      setText("");
      setNotice(r.notice);
    } catch (e2) {
      toast((e2 as ApiError).problem?.title ?? "Couldn't send");
    } finally {
      setSending(false);
    }
  }
  async function setBlocked(blocked: boolean) {
    setMenu(false);
    if (blocked && !window.confirm(`Block ${t!.other.name}? Neither of you can send messages, and you won't see each other's jobs or offers.`)) return;
    await api("POST", `/v1/conversations/${t!.id}/block`, { blocked });
    setT((o) => o && ({ ...o, blocked: { ...o.blocked, byMe: blocked } }));
    toast(blocked ? `${t!.other.name} is blocked` : `${t!.other.name} is unblocked`);
  }

  const alerts = t.kind === "alerts";
  const lastMine = [...t.messages].reverse().find((m) => m.mine);
  const seen = !!(lastMine && t.otherReadAt && new Date(t.otherReadAt) >= new Date(lastMine.at));
  const canSend = !alerts && !t.blocked.byMe && !t.blocked.byThem;
  return (
    <section className="thread-page">
      <div className="thread-head">
        <BackButton to="/messages" inline />
        {alerts ? <span className="chat-avatar hp" aria-hidden="true">H</span> : <Avatar name={t.other.name} url={t.other.avatarUrl} />}
        <div className="grow">
          <b>{alerts ? "Hourpay job alerts" : t.other.name}</b>
          <div className="small muted">
            {alerts ? <Link to="/me?tab=notifications">Alert settings</Link>
              : <>{t.role === "worker" ? "Hirer" : "Worker"} · <Link to={t.role === "worker" ? `/jobs/${t.job!.id}` : "/hire"}>{t.job!.title}</Link>{t.booked && <> · <span className="ok-text">Booked</span></>}</>}
          </div>
        </div>
        {!alerts && t.engagementId && !t.blocked.byMe && !t.blocked.byThem && <CallButton engagementId={t.engagementId} name={t.other.name} className="btn ghost sm" />}
        {!alerts && (
          <div className="menu-wrap">
            <button className="btn ghost sm" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)} aria-label="Chat options">•••</button>
            {menu && (
              <div className="menu" role="menu">
                <button role="menuitem" onClick={() => { setMenu(false); setReport(true); }}>Report {t.other.name}</button>
                <button role="menuitem" onClick={() => setBlocked(!t.blocked.byMe)}>{t.blocked.byMe ? "Unblock" : "Block"} {t.other.name}</button>
                <Link role="menuitem" to="/support">Get help from support</Link>
              </div>
            )}
          </div>
        )}
      </div>

      {!alerts && !t.booked && <p className="banner info small">Phone numbers and emails stay hidden until {t.role === "worker" ? "you're" : "the worker is"} booked; after that you can call through Hourpay without sharing your number. Never pay or get paid outside Hourpay: escrow protects you both.</p>}
      {t.blocked.byMe && <p className="banner warn small">You blocked {t.other.name}. <button className="linklike" onClick={() => setBlocked(false)}>Unblock</button></p>}
      {t.blocked.byThem && <p className="banner warn small">You can't message {t.other.name} any more.</p>}

      <div className="thread" aria-live="polite">
        {t.messages.length === 0 && <p className="muted center small">{alerts ? "Job alerts will appear here." : `Say hello to ${t.other.name}. Ask about the job, the place, or what to bring.`}</p>}
        {t.messages.map((m, i) => {
          const day = new Date(m.at).toDateString();
          const showDay = i === 0 || new Date(t.messages[i - 1].at).toDateString() !== day;
          return (
            <div key={m.id}>
              {showDay && <p className="day-sep"><span>{day === new Date().toDateString() ? "Today" : new Date(m.at).toLocaleDateString("en-NG", { weekday: "long", day: "numeric", month: "short" })}</span></p>}
              <div className={`bubble ${m.mine ? "mine" : m.fromHourpay ? "hourpay" : "theirs"}`}>
                <p className="prewrap">{m.body}</p>
                {m.link && <Link className="btn secondary sm" to={m.link}>View job</Link>}
                <span className="meta">{new Date(m.at).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit", hour12: false })}{m.masked && " · contact hidden"}{m === lastMine && seen && " · Seen"}</span>
              </div>
            </div>
          );
        })}
        <div ref={end} />
      </div>

      {notice && <p className="banner warn small" role="status">{notice}</p>}
      {canSend && (
        <form className="composer" onSubmit={send}>
          <textarea rows={1} maxLength={1000} placeholder={`Message ${t.other.name}`} aria-label={`Message ${t.other.name}`} value={text}
            onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); (e.currentTarget.form as HTMLFormElement).requestSubmit(); } }} />
          <button className="btn primary" disabled={sending || !text.trim()} aria-label="Send">Send</button>
        </form>
      )}
      {report && <ReportSheet name={t.other.name} conversationId={t.id} onClose={(blocked) => { setReport(false); if (blocked) setT((o) => o && ({ ...o, blocked: { ...o.blocked, byMe: true } })); }} />}
    </section>
  );
}

function ReportSheet({ name, conversationId, onClose }: { name: string; conversationId: string; onClose: (blocked?: boolean) => void }) {
  const { toast } = useApp();
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [block, setBlock] = useState(true);
  const [busy, setBusy] = useState(false);
  return (
    <div className="scrim" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <form className="sheet stack" role="dialog" aria-label={`Report ${name}`} onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await api("POST", `/v1/conversations/${conversationId}/report`, { reason, note: note.trim() || undefined, block });
          toast("Thanks. Our Safety team will review this chat within 24 hours");
          onClose(block);
        } catch (err) { toast((err as ApiError).problem?.title ?? "Couldn't send the report"); } finally { setBusy(false); }
      }}>
        <div className="handle" />
        <h2>Report {name}</h2>
        <p className="muted small">Our Safety team reads this chat and acts within 24 hours. {name} isn't told who reported them. In danger? Call 112.</p>
        <fieldset className="stack-sm">
          <legend className="field-label">What happened?</legend>
          {REASONS.map(([v, l]) => (
            <label key={v} className="radio-row"><input type="radio" name="reason" value={v} checked={reason === v} onChange={() => setReason(v)} /> {l}</label>
          ))}
        </fieldset>
        <label className="stack-sm"><span className="field-label">Anything else? (optional)</span><textarea rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <label className="radio-row"><input type="checkbox" checked={block} onChange={(e) => setBlock(e.target.checked)} /> Also block {name}</label>
        <div className="row">
          <button type="button" className="btn ghost grow" onClick={() => onClose()}>Cancel</button>
          <button className="btn primary grow" disabled={!reason || busy}>{busy ? "Sending…" : "Send report"}</button>
        </div>
      </form>
    </div>
  );
}
