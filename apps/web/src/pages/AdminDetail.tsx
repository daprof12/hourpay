import { useEffect, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { Loading } from "../Loading";
import { api, ApiError, moneyIn, when } from "../api";
import { AdminPage, UserLink } from "./AdminOps";
import { fmtPhone } from "./Login";
import { StarRow } from "../Stars";
import { entryLabel, HistoryList, LedgerList, REF_LABEL, refLink, RowLink, SAFETY_LABEL, SHIFT_LABEL } from "./adminLinks";

/** Detail pages behind every admin list: a job, a visit, a payout, a ledger entry, a safety event. Read-only. */
const date = (iso: string) => new Date(iso).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" });
const hrs = (m: number) => `${(m / 60).toFixed(2).replace(/\.00$/, "")} h`;
const STAMP: Record<string, string> = {
  live: "approved", approved: "approved", settled: "approved", completed: "approved", resolved: "approved", confirmed: "approved",
  cancelled: "danger", failed: "danger", disputed: "danger", voided: "danger", no_show: "danger", handshake_failed: "danger", open: "danger", declined: "danger", expired: "pending",
};
const Stamp = ({ s, label }: { s: string; label?: string }) => <span className={`stamp ${STAMP[s] ?? "pending"}`}>{label ?? s.replace(/_/g, " ")}</span>;

/** Load one record; shows loading and not-found states. */
function useRecord<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!url) return;
    setData(null); setErr("");
    api<T>("GET", url).then(setData).catch((e) => setErr((e as ApiError).problem?.title ?? "Couldn't load this"));
  }, [url]);
  return { data, err };
}
function Shell({ title, back, err, loading, children, sub }: { title: string; back: { to: string; label: string }; err: string; loading: boolean; sub?: string; children?: ReactNode }) {
  if (err) return <AdminPage title={title} back={back}><p className="err">{err}</p></AdminPage>;
  if (loading) return <AdminPage title={title} back={back}><Loading as="detail" /></AdminPage>;
  return <AdminPage title={title} sub={sub} back={back}>{children}</AdminPage>;
}

const Card = ({ title, children }: { title: ReactNode; children: ReactNode }) => <div className="card stack"><h2>{title}</h2>{children}</div>;

// ------------------------------------------------------------------ Job
export function AdminJobDetail() {
  const { id } = useParams();
  const { data: j, err } = useRecord<any>(`/v1/admin/jobs/${id}`), naira = moneyIn(j?.country);
  return (
    <Shell title={j?.title ?? "Job"} back={{ to: "/admin/jobs", label: "Jobs" }} err={err} loading={!j}
      sub={j ? `${j.categoryName}${j.custom ? " (custom)" : ""} · ${[j.area, j.city].filter(Boolean).join(", ") || (j.workMode === "remote" ? "Remote" : "")} · posted ${date(j.createdAt)}` : undefined}>
      {j && (
        <>
          <div className="row wrap"><Stamp s={j.status} />{j.directHire && <span className="stamp vetted">Direct hire to {j.directHire.name}</span>}{j.vettedOnly && <span className="stamp vetted">Vetted only</span>}{j.aiDrafted && <span className="chip">AI-drafted</span>}</div>
          {j.removedReason && <p className="banner danger small">Removed: {j.removedReason}</p>}
          <div className="admin-cols">
            <div className="stack">
              <Card title="Job">
                <dl className="kv">
                  <dt>Hirer</dt><dd><UserLink id={j.hirer.id} name={j.hirer.name} phone={j.hirer.phone} /> <span className="small muted mono">{fmtPhone(j.hirer.phone)}</span>{j.hirer.status === "suspended" && <span className="danger-text small"> · suspended</span>}</dd>
                  <dt>Pay</dt><dd className="mono">{j.payType === "fixed" ? `${naira(j.rateKobo)} fixed` : `${naira(j.rateKobo, { perHour: true })} × ${j.hoursPerDay} h`} × {j.days} day{j.days > 1 ? "s" : ""} × {j.headcount}</dd>
                  <dt>Paid by</dt><dd>{j.paymentMethod === "wallet" ? <>Wallet escrow · <span className="mono">{naira(j.escrowKobo)}</span> unfilled</> : j.paymentMethod === "cash" ? "Cash, day by day" : "Transfer, day by day"}</dd>
                  <dt>Fees</dt><dd className="mono">Hirer {j.fees.employerPct}% · worker {j.fees.workerPct}%</dd>
                  <dt>Filled</dt><dd>{j.filled} of {j.headcount}</dd>
                  <dt>Starts</dt><dd>{when(j.startsAt)}</dd>
                  {j.address && <><dt>Address</dt><dd>{j.address}</dd></>}
                </dl>
                {j.description && <p className="small">{j.description}</p>}
              </Card>
              <Card title={<>Workers booked <span className="muted small">({j.engagements.length})</span></>}>
                {j.engagements.length === 0 ? <p className="muted small">Nobody booked yet.</p> : j.engagements.map((e: any) => (
                  <div key={e.id} className="stack-sm">
                    <div className="row-between"><span><UserLink id={e.worker.id} name={e.worker.name} phone={e.worker.phone} /> <span className="small muted">· {naira(e.rateKobo)} · {e.days} day{e.days > 1 ? "s" : ""}{j.paymentMethod === "wallet" ? ` · escrow ${naira(e.escrowKobo)}` : ""}</span></span><Stamp s={e.status} /></div>
                    <ul className="ledger">
                      {e.shifts.map((s: any) => (
                        <RowLink key={s.id} to={`/admin/shifts/${s.id}`}>
                          <div><b>Day {s.day}</b><span className="small muted">{when(s.scheduledStart)}{s.minutes != null ? ` · ${hrs(s.minutes)}` : ""}{s.workerNetKobo != null ? ` · worker gets ${naira(s.workerNetKobo)}` : ""}</span></div>
                          <span className="small">{SHIFT_LABEL[s.status] ?? s.status}</span>
                        </RowLink>
                      ))}
                    </ul>
                  </div>
                ))}
              </Card>
              <Card title={<>Offers <span className="muted small">({j.offers.length})</span></>}>
                {j.offers.length === 0 ? <p className="muted small">No offers.</p> : (
                  <ul className="ledger">
                    {j.offers.map((o: any) => (
                      <RowLink key={o.id} to={`/admin/users/${o.worker.id}`}>
                        <div><b>{o.worker.name ?? fmtPhone(o.worker.phone)}</b><span className="small muted">{naira(o.rateKobo)} · round {o.round + 1} · {when(o.createdAt)}</span></div>
                        <span className="small">{o.status}</span>
                      </RowLink>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
            <div className="stack">
              <Card title="Money"><LedgerList entries={j.ledger} country={j.country} /></Card>
              <Card title="Reviews">
                {j.reviews.length === 0 ? <p className="muted small">None yet.</p> : (
                  <ul className="ledger">
                    {j.reviews.map((r: any) => (
                      <RowLink key={r.id} to={`/admin/users/${r.reviewee.id}`} className={r.hidden ? "retired" : ""}>
                        <div><span className="small"><StarRow rating={r.rating} /> {r.reviewer.name} → {r.reviewee.name}{r.hidden ? " · hidden" : ""}</span>{r.comment && <span className="small">"{r.comment}"</span>}<span className="small muted">{date(r.createdAt)}</span></div>
                      </RowLink>
                    ))}
                  </ul>
                )}
              </Card>
              <Card title="History"><HistoryList items={j.history} /></Card>
            </div>
          </div>
        </>
      )}
    </Shell>
  );
}

// ------------------------------------------------------------------ Visit (shift)
const DECISION: Record<string, string> = { pay_full: "Paid in full", pay_partial: "Part-paid", refund: "Refunded to hirer", cash_paid: "Closed as paid (cash)", cash_unpaid: "Hirer didn't pay (cash)" };
export function AdminShiftDetail() {
  const { id } = useParams();
  const { data: s, err } = useRecord<any>(`/v1/admin/shifts/${id}`), naira = moneyIn(s?.country);
  return (
    <Shell title={s ? `${s.job.title} · day ${s.day}` : "Visit"} back={{ to: s ? `/admin/jobs/${s.job.id}` : "/admin/jobs", label: s ? "Job" : "Jobs" }} err={err} loading={!s}
      sub={s ? `${[s.job.area, s.job.city].filter(Boolean).join(", ") || "Remote"} · ${when(s.scheduledStart)}` : undefined}>
      {s && (
        <>
          <div className="row wrap"><Stamp s={s.status} label={SHIFT_LABEL[s.status] ?? s.status} />{s.payment.method !== "wallet" && <span className="stamp cash">{s.payment.method === "cash" ? "Cash" : "Transfer"}</span>}{s.status === "disputed" && <Link className="btn secondary sm" to="/admin/disputes">Decide in Disputes</Link>}</div>
          <div className="admin-cols">
            <div className="stack">
              <Card title="Visit">
                <dl className="kv">
                  <dt>Worker</dt><dd><UserLink {...s.worker} /> <span className="small muted mono">{fmtPhone(s.worker.phone)}</span></dd>
                  <dt>Hirer</dt><dd><UserLink {...s.hirer} /> <span className="small muted mono">{fmtPhone(s.hirer.phone)}</span></dd>
                  <dt>Job</dt><dd><Link to={`/admin/jobs/${s.job.id}`}>{s.job.title}</Link></dd>
                  <dt>Clocked in</dt><dd>{s.clockInAt ? <>{when(s.clockInAt)}{s.clockInProof ? <span className="small muted"> · {s.clockInProof === "qr" ? "QR code" : "face check"}</span> : null}</> : <span className="muted">Not yet</span>}</dd>
                  <dt>Clocked out</dt><dd>{s.clockOutAt ? when(s.clockOutAt) : <span className="muted">Not yet</span>}</dd>
                  <dt>Billable</dt><dd>{s.billableMinutes != null ? `${hrs(s.billableMinutes)} of ${hrs(s.maxMinutes)}` : "—"}</dd>
                  {s.approvedAt && <><dt>Approved</dt><dd>{when(s.approvedAt)} <span className="small muted">· {String(s.approvedBy ?? "").startsWith("admin:") ? "by staff" : String(s.approvedBy ?? "").startsWith("hirer:") ? "by the hirer" : "automatically"}</span></dd></>}
                  {s.cancelledAt && <><dt>Cancelled</dt><dd>{when(s.cancelledAt)} by {s.cancelledBy}{s.cancelReason ? `: ${s.cancelReason}` : ""}</dd></>}
                  {s.lastSeen && <><dt>Last location</dt><dd><a href={`https://maps.google.com/?q=${s.lastSeen.lat},${s.lastSeen.lng}`} target="_blank" rel="noopener noreferrer">Map ↗</a> <span className="small muted">· {when(s.lastSeen.at)}</span></dd></>}
                </dl>
                {s.workLog && <p className="small"><b>Work log:</b> {s.workLog}</p>}
              </Card>
              <Card title="Pay">
                {s.amounts ? (
                  <dl className="kv">
                    <dt>Gross</dt><dd className="mono">{naira(s.amounts.gross)}</dd>
                    <dt>Worker gets</dt><dd className="mono">{naira(s.amounts.workerNet)} <span className="small muted">after {naira(s.amounts.workerFee)} fee</span></dd>
                    <dt>Hirer pays</dt><dd className="mono">{naira(s.amounts.releaseTotal)} <span className="small muted">incl. {naira(s.amounts.employerFee)} fee</span></dd>
                  </dl>
                ) : <p className="muted small">Worked time isn't in yet.</p>}
                {s.payment.method !== "wallet" && (
                  <p className="small">{s.payment.hirerPaidAt ? `Hirer said paid ${when(s.payment.hirerPaidAt)}. ` : ""}{s.payment.workerReceivedAt ? `Worker confirmed ${when(s.payment.workerReceivedAt)}. ` : ""}{s.payment.problemAt ? `Worker reported not paid ${when(s.payment.problemAt)}${s.payment.problemNote ? `: "${s.payment.problemNote}"` : ""}.` : ""}</p>
                )}
                {s.decision && <p className="banner info small"><b>{DECISION[s.decision.outcome] ?? s.decision.outcome}</b>{s.decision.minutes ? ` · ${hrs(s.decision.minutes)}` : ""} by {s.decision.by ?? "staff"}, {when(s.decision.at)}: {s.decision.note}</p>}
              </Card>
              <Card title="All days of this booking">
                <ul className="ledger">
                  {s.otherDays.map((d: any) => (
                    <RowLink key={d.id} to={d.current ? null : `/admin/shifts/${d.id}`}>
                      <div><b>Day {d.day}{d.current ? " (this one)" : ""}</b><span className="small muted">{when(d.scheduledStart)}</span></div>
                      <span className="small">{SHIFT_LABEL[d.status] ?? d.status}</span>
                    </RowLink>
                  ))}
                </ul>
              </Card>
            </div>
            <div className="stack">
              <Card title="Safety">
                {s.safety.length === 0 && s.handshakes.length === 0 ? <p className="muted small">Nothing raised on this visit.</p> : (
                  <ul className="ledger">
                    {s.safety.map((e: any) => (
                      <RowLink key={e.id} to={`/admin/safety/${e.id}`}>
                        <div><b>{SAFETY_LABEL[e.kind] ?? e.kind}</b><span className="small muted">{e.by ?? "System"} · {when(e.createdAt)}{e.note ? ` · ${e.note}` : ""}</span></div>
                        <span className="small">{e.status}</span>
                      </RowLink>
                    ))}
                    {s.handshakes.map((h: any, i: number) => <li key={i}><div><b>Door Handshake</b><span className="small muted">{when(h.at)}</span></div><span className="small">{h.status.replace(/_/g, " ")}</span></li>)}
                  </ul>
                )}
              </Card>
              <Card title="Money"><LedgerList entries={s.ledger} country={s.country} /></Card>
              <Card title="History"><HistoryList items={s.history} /></Card>
            </div>
          </div>
        </>
      )}
    </Shell>
  );
}

// ------------------------------------------------------------------ Payout
export function AdminPayoutDetail() {
  const { id } = useParams();
  const { data: w, err } = useRecord<any>(`/v1/admin/withdrawals/${id}`), naira = moneyIn(w?.country);
  return (
    <Shell title={w ? `Payout ${naira(w.amountKobo)}` : "Payout"} back={{ to: "/admin/payouts", label: "Payouts" }} err={err} loading={!w}
      sub={w ? `${w.user.name ?? fmtPhone(w.user.phone)} · ${when(w.createdAt)}` : undefined}>
      {w && (
        <>
          <div className="row wrap"><Stamp s={w.status} />{w.status === "processing" && <Link className="btn secondary sm" to="/admin/payouts">Settle or fail in Payouts</Link>}</div>
          {w.failureReason && <p className="banner danger small">Failed: {w.failureReason}</p>}
          <div className="admin-cols">
            <div className="stack">
              <Card title="Payout">
                <dl className="kv">
                  <dt>To</dt><dd><UserLink id={w.user.id} name={w.user.name} phone={w.user.phone} /> <span className="small muted">· Level {w.user.kycLevel}</span></dd>
                  <dt>Bank</dt><dd>{w.bank.name} · <span className="mono">{w.bank.accountNo}</span></dd>
                  <dt>Account name</dt><dd>{w.bank.accountName}</dd>
                  <dt>Provider</dt><dd className="mono">{w.provider ?? "—"}{w.reference ? ` · ${w.reference}` : ""}{w.providerRef ? ` · ${w.providerRef}` : ""}</dd>
                  <dt>Requested</dt><dd>{when(w.createdAt)}</dd>
                  {w.updatedAt && <><dt>Updated</dt><dd>{when(w.updatedAt)}</dd></>}
                  <dt>Wallet now</dt><dd className="mono">{naira(w.walletKobo)}</dd>
                </dl>
              </Card>
              <Card title="Their other payouts">
                {w.recent.length === 0 ? <p className="muted small">None.</p> : (
                  <ul className="ledger">{w.recent.map((r: any) => (
                    <RowLink key={r.id} to={`/admin/payouts/${r.id}`}><div><b className="mono">{naira(r.amountKobo)}</b><span className="small muted">{when(r.createdAt)}</span></div><span className="small">{r.status}</span></RowLink>
                  ))}</ul>
                )}
              </Card>
            </div>
            <div className="stack">
              <Card title="Money"><LedgerList entries={w.ledger} country={w.country} /></Card>
              <Card title="History"><HistoryList items={w.history} /></Card>
            </div>
          </div>
        </>
      )}
    </Shell>
  );
}

// ------------------------------------------------------------------ Ledger entry
const ACCOUNT_LABEL: Record<string, string> = {
  available: "wallet", escrow: "escrow", commission_due: "commission owed", fee_revenue: "fee revenue", psp_clearing: "payment provider",
  payout_in_transit: "payouts in transit", assessment_revenue: "assessment revenue", training_revenue: "training revenue",
};
function accountLink(p: any): string | null {
  if (p.ownerType === "user") return `/admin/users/${p.ownerId}`;
  if (p.ownerType === "job") return `/admin/jobs/${p.ownerId}`;
  if (p.ownerType === "engagement" && p.jobId) return `/admin/jobs/${p.jobId}`;
  return null;
}
export function AdminLedgerEntry() {
  const { id } = useParams();
  const { data: e, err } = useRecord<any>(`/v1/admin/ledger/${id}`), naira = moneyIn(e?.country);
  const ref = e ? (e.refJobId ? `/admin/jobs/${e.refJobId}` : refLink(e.refType, e.refId)) : null;
  return (
    <Shell title={e ? entryLabel(e.kind) : "Ledger entry"} back={{ to: "/admin/payouts", label: "Payouts & ledger" }} err={err} loading={!e}
      sub={e ? `${naira(e.totalKobo)} · ${when(e.at)}` : undefined}>
      {e && (
        <div className="admin-cols">
          <div className="stack">
            <Card title="Entry">
              <dl className="kv">
                <dt>Type</dt><dd>{entryLabel(e.kind)} <span className="small muted mono">({e.kind})</span></dd>
                {e.memo && <><dt>Memo</dt><dd>{e.memo}</dd></>}
                <dt>For</dt><dd>{e.refType ? (ref ? <Link to={ref}>{REF_LABEL[e.refType] ?? e.refType}</Link> : (REF_LABEL[e.refType] ?? e.refType)) : "—"}{e.refId && <span className="small muted mono"> · {e.refId}</span>}</dd>
                <dt>When</dt><dd>{when(e.at)}</dd>
                <dt>Balanced</dt><dd>{e.balanced ? <span className="ok-text">Yes: debits equal credits</span> : <span className="danger-text">No: report to engineering</span>}</dd>
                <dt>Key</dt><dd className="mono small">{e.key}</dd>
              </dl>
            </Card>
          </div>
          <div className="stack">
            <Card title="Postings">
              <ul className="ledger">
                {e.postings.map((p: any) => (
                  <RowLink key={p.id} to={accountLink(p)}>
                    <div><b>{p.ownerType === "user" ? (p.ownerName ?? "User") : p.ownerType === "platform" ? "Hourpay" : REF_LABEL[p.ownerType] ?? p.ownerType}</b><span className="small muted">{ACCOUNT_LABEL[p.kind] ?? p.kind}{p.ownerType !== "platform" && p.ownerType !== "user" ? ` · ${String(p.ownerId).slice(0, 8)}` : ""}</span></div>
                    <span className={`mono ${p.amountKobo < 0 ? "danger-text" : "ok-text"}`}>{p.amountKobo < 0 ? `−${naira(-p.amountKobo)}` : `+${naira(p.amountKobo)}`}</span>
                  </RowLink>
                ))}
              </ul>
            </Card>
          </div>
        </div>
      )}
    </Shell>
  );
}

// ------------------------------------------------------------------ Safety event
export function AdminSafetyDetail() {
  const { id } = useParams();
  const { data: s, err } = useRecord<any>(`/v1/admin/safety-events/${id}`);
  return (
    <Shell title={s ? SAFETY_LABEL[s.kind] ?? s.kind : "Safety alert"} back={{ to: "/admin/safety", label: "Safety" }} err={err} loading={!s}
      sub={s ? `${s.user?.name ?? "Unknown"} · ${when(s.createdAt)}` : undefined}>
      {s && (
        <>
          <div className="row wrap"><Stamp s={s.status} />{s.status !== "resolved" && <Link className="btn secondary sm" to="/admin/safety">Handle in Safety</Link>}</div>
          {s.resolution && <p className="banner info small">{s.status === "resolved" ? "Resolved" : "Note"}{s.handledBy ? ` by ${s.handledBy}` : ""}{s.handledAt ? `, ${when(s.handledAt)}` : ""}: {s.resolution}</p>}
          <div className="admin-cols">
            <div className="stack">
              <Card title="Alert">
                <dl className="kv">
                  <dt>Raised by</dt><dd>{s.user ? <><UserLink {...s.user} /> <span className="small muted mono">{s.user.phone && fmtPhone(s.user.phone)}</span></> : "Unknown"}</dd>
                  <dt>When</dt><dd>{when(s.createdAt)}</dd>
                  {s.note && <><dt>Note</dt><dd>{s.note}</dd></>}
                  {s.lat != null && <><dt>Where</dt><dd><a href={`https://maps.google.com/?q=${s.lat},${s.lng}`} target="_blank" rel="noopener noreferrer">Map ↗</a></dd></>}
                </dl>
              </Card>
              {s.visit && (
                <Card title="The visit">
                  <dl className="kv">
                    <dt>Job</dt><dd><Link to={`/admin/jobs/${s.visit.job.id}`}>{s.visit.job.title}</Link> <span className="small muted">· {[s.visit.job.area, s.visit.job.city].filter(Boolean).join(", ")}</span></dd>
                    <dt>Visit</dt><dd><Link to={`/admin/shifts/${s.visit.id}`}>Day {s.visit.day}</Link> <span className="small muted">· {SHIFT_LABEL[s.visit.status] ?? s.visit.status}</span></dd>
                    <dt>Worker</dt><dd><UserLink {...s.visit.worker} /> <span className="small muted mono">{fmtPhone(s.visit.worker.phone)}</span></dd>
                    <dt>Hirer</dt><dd><UserLink {...s.visit.hirer} /> <span className="small muted mono">{fmtPhone(s.visit.hirer.phone)}</span></dd>
                    {s.visit.lastSeen && <><dt>Last location</dt><dd><a href={`https://maps.google.com/?q=${s.visit.lastSeen.lat},${s.visit.lastSeen.lng}`} target="_blank" rel="noopener noreferrer">Map ↗</a> <span className="small muted">· {when(s.visit.lastSeen.at)}</span></dd></>}
                  </dl>
                </Card>
              )}
            </div>
            <div className="stack">
              <Card title="Their earlier alerts">
                {s.earlier.length === 0 ? <p className="muted small">None.</p> : (
                  <ul className="ledger">{s.earlier.map((e: any) => (
                    <RowLink key={e.id} to={`/admin/safety/${e.id}`}><div><b>{SAFETY_LABEL[e.kind] ?? e.kind}</b><span className="small muted">{when(e.createdAt)}</span></div><span className="small">{e.status}</span></RowLink>
                  ))}</ul>
                )}
              </Card>
              <Card title="History"><HistoryList items={s.history} /></Card>
            </div>
          </div>
        </>
      )}
    </Shell>
  );
}
