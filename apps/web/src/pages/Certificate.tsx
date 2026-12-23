import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { useApp } from "../App";
import { qrSvgPath } from "../qr";
import { PublicFrame, shareLink } from "./Profile";
import { Logo } from "../Logo";

/** A vetted-skill certificate. It lives at /v/<number> so anyone can check it is genuine and still valid. */
export interface Certificate {
  number: string; holder: string; category: string; skill: string; method: string; methodLabel: string;
  centre: { id: string; name: string; city: string; state: string } | null;
  firstIssuedAt: string; issuedAt: string; validUntil: string; status: "valid" | "expired" | "revoked" | "paused"; revokedAt: string | null;
  verifiedPlus: boolean; idVerified: boolean; profilePath: string | null;
  scores: { onlineScore: number | null; practicalScore: number | null } | null;
  verifyPath: string; sharePath: string; showScore?: boolean;
}
const day = (d: string) => new Date(d).toLocaleDateString("en-NG", { day: "numeric", month: "long", year: "numeric" });
const STATUS = { valid: { label: "Valid", stamp: "verified" }, expired: { label: "Expired", stamp: "pending" }, revoked: { label: "Revoked", stamp: "danger" }, paused: { label: "Under review", stamp: "pending" } } as const;

/** Share link: opens a page with a link preview, then the verify page. */
const shareUrl = (c: Certificate) => `${location.origin}${c.sharePath}`;
const shareTitle = (c: Certificate) => `${c.holder}: Vetted ${c.skill} on Hourpay (${c.number})`;

function QrCode({ text, label }: { text: string; label: string }) {
  const { path, size } = qrSvgPath(text);
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" /><path d={path} fill="#000" />
    </svg>
  );
}

function HowVetted({ c }: { c: Certificate }) {
  const at = c.centre ? <> at <b>{c.centre.name}</b>, {c.centre.city}</> : null;
  switch (c.method) {
    case "online": return <>having passed Hourpay's online skills test.</>;
    case "practical": return <>having passed a practical assessment{at}.</>;
    case "online_practical": return <>having passed Hourpay's online skills test and a practical assessment{at}.</>;
    default: return <>after Hourpay checked their trade qualification.</>;
  }
}

/** The certificate itself, as shown on screen and printed to PDF. */
export function CertificateDoc({ c }: { c: Certificate }) {
  const verifyUrl = `${location.origin}${c.verifyPath}`;
  const st = STATUS[c.status];
  return (
    <article className={`certificate ${c.status}`} aria-label={`Certificate ${c.number}`}>
      <header className="cert-head">
        <span className="logo"><Logo height={30} tone="paper" /></span>
        <span className={`stamp ${st.stamp}`}>{st.label}</span>
      </header>
      <p className="overline">Certificate of skill</p>
      <p className="cert-lead">This certifies that</p>
      <h1 className="cert-name">{c.holder}</h1>
      <p className="cert-lead">is <b>Vetted</b> as a</p>
      <h2 className="cert-skill">{c.skill}</h2>
      <p className="cert-lead"><HowVetted c={c} /></p>
      {c.scores && (
        <p className="small cert-lead">
          {[c.scores.onlineScore != null && `Online test ${c.scores.onlineScore}%`, c.scores.practicalScore != null && `Practical ${c.scores.practicalScore}%`].filter(Boolean).join(" · ")}
        </p>
      )}
      <div className="cert-foot">
        <dl className="cert-facts">
          <div><dt>Certificate no.</dt><dd className="mono">{c.number}</dd></div>
          <div><dt>First issued</dt><dd>{day(c.firstIssuedAt)}</dd></div>
          {c.issuedAt.slice(0, 10) !== c.firstIssuedAt.slice(0, 10) && <div><dt>Renewed</dt><dd>{day(c.issuedAt)}</dd></div>}
          <div><dt>{c.status === "expired" ? "Expired" : "Valid until"}</dt><dd>{day(c.validUntil)}</dd></div>
          <div><dt>Identity</dt><dd>{c.verifiedPlus ? "Verified+ (ID, face, guarantors)" : c.idVerified ? "National ID and live face check" : "Not verified"}</dd></div>
        </dl>
        <figure className="cert-qr">
          <QrCode text={verifyUrl} label={`QR code to check certificate ${c.number}`} />
          <figcaption className="fine">Scan or visit<br /><span className="mono">{verifyUrl.replace(/^https?:\/\//, "")}</span></figcaption>
        </figure>
      </div>
      <p className="fine cert-note">Check this certificate is genuine by scanning the code. The live page always shows if it's still valid. It never shows phone numbers or ID numbers.</p>
    </article>
  );
}

/** Public verify page (/v/<number>): no login. "?print=1" opens the print dialog to save a PDF. */
export function CertificatePage() {
  const { number = "" } = useParams();
  const [params] = useSearchParams();
  const [c, setC] = useState<Certificate | null>(null);
  const [missing, setMissing] = useState(false);
  const [msg, setMsg] = useState("");
  useEffect(() => { api<Certificate>("GET", `/v1/public/certificates/${encodeURIComponent(number)}`).then(setC).catch(() => setMissing(true)); }, [number]);
  useEffect(() => {
    if (!c) return;
    document.title = `${c.status === "valid" ? `${c.holder}: Vetted ${c.skill}` : `${c.holder}: ${c.skill} certificate ${STATUS[c.status].label.toLowerCase()}`} (${c.number}) | Hourpay`;
    if (params.get("print") === "1") setTimeout(() => window.print(), 300);
    return () => { document.title = "Hourpay"; };
  }, [c]);
  if (missing) {
    return (
      <PublicFrame cta="Join Hourpay">
        <div className="banner danger" role="alert"><b>No certificate with the number {number.toUpperCase()}.</b> Check the number, or ask the person to share the link from their Hourpay app. A certificate that isn't on this page isn't genuine.</div>
      </PublicFrame>
    );
  }
  if (!c) return <PublicFrame cta="Join Hourpay"><p className="muted">Checking certificate…</p></PublicFrame>;
  const say = (m: string) => { setMsg(m); setTimeout(() => setMsg(""), 3000); };
  return (
    <PublicFrame cta="Hire on Hourpay">
      <div className={`banner ${c.status === "valid" ? "ok" : c.status === "revoked" ? "danger" : "warn"} no-print`} role="status">
        {c.status === "valid" && <><b>Genuine and valid.</b> {c.holder} is vetted as a {c.skill.toLowerCase()} on Hourpay, until {day(c.validUntil)}.</>}
        {c.status === "expired" && <><b>Expired on {day(c.validUntil)}.</b> This was a genuine certificate, but {c.holder} hasn't renewed it. Ask them to get re-assessed.</>}
        {c.status === "revoked" && <><b>Revoked{c.revokedAt ? ` on ${day(c.revokedAt)}` : ""}.</b> Hourpay withdrew this certificate. Don't rely on it.</>}
        {c.status === "paused" && <><b>Under review.</b> Hourpay is looking into complaints about {c.holder}'s work, so this certificate is paused until we decide. Don't rely on it for now.</>}
      </div>
      <CertificateDoc c={c} />
      <div className="receipt-actions no-print">
        <button className="btn secondary" onClick={() => shareLink(shareUrl(c), shareTitle(c), say)}>Share</button>
        <button className="btn secondary" onClick={() => window.print()}>Save PDF</button>
        {c.profilePath && <Link className="btn ghost" to={c.profilePath}>See {c.holder.split(/\s+/)[0]}'s profile</Link>}
      </div>
      {msg && <div className="toast" role="status">{msg}</div>}
    </PublicFrame>
  );
}

/** My Profile → Certificates: one per vetted skill, to view, share or save as PDF. */
export function MyCertificates() {
  const { toast } = useApp();
  const [list, setList] = useState<Certificate[] | null>(null);
  const load = () => api<Certificate[]>("GET", "/v1/me/certificates").then(setList).catch(() => setList([]));
  useEffect(() => { load(); }, []);
  if (!list) return null;
  async function setShowScore(c: Certificate, showScore: boolean) {
    try {
      await api("PUT", `/v1/me/certificates/${c.number}`, { showScore });
      toast(showScore ? "Scores now show on this certificate" : "Scores hidden");
      load();
    } catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't save"); }
  }
  return (
    <div className="card stack" id="certificates">
      <h2>Certificates</h2>
      {list.length === 0 ? (
        <p className="muted small">Pass a Hourpay skills assessment to get a Vetted certificate you can share with hirers and print. <Link to="/grow">Get vetted</Link></p>
      ) : (
        <>
          <p className="muted small">Each has a QR code and a link anyone can open to check it's genuine. It shows your full name, never your phone or ID number.</p>
          <ul className="cert-list">
            {list.map((c) => (
              <li key={c.number} className="stack-tight">
                <div className="row-between">
                  <span><b>{c.skill}</b> <span className={`stamp ${STATUS[c.status].stamp}`}>{STATUS[c.status].label}</span></span>
                  <span className="mono small">{c.number}</span>
                </div>
                <span className="small muted">
                  {c.methodLabel}{c.centre ? ` · ${c.centre.name}` : ""} · {c.status === "expired" ? "Expired" : c.status === "revoked" ? "Revoked" : c.status === "paused" ? "Under review · valid until" : "Valid until"} {day(c.status === "revoked" && c.revokedAt ? c.revokedAt : c.validUntil)}
                </span>
                {c.status !== "valid" && <span className="small">{c.status === "expired" ? <Link to="/grow">Renew: get re-assessed</Link> : c.status === "paused" ? "Paused while Hourpay reviews complaints. You'll be told the outcome." : "Hourpay withdrew this certificate. Contact support if you think that's wrong."}</span>}
                {c.scores && (
                  <label className="check small"><input type="checkbox" checked={!!c.showScore} onChange={(e) => setShowScore(c, e.target.checked)} />
                    <span>Show my scores ({[c.scores.onlineScore != null && `test ${c.scores.onlineScore}%`, c.scores.practicalScore != null && `practical ${c.scores.practicalScore}%`].filter(Boolean).join(", ")})</span></label>
                )}
                <div className="receipt-actions">
                  <Link className="btn secondary sm" to={c.verifyPath}>View</Link>
                  <button className="btn secondary sm" disabled={c.status === "revoked" || c.status === "paused"} onClick={() => shareLink(shareUrl(c), shareTitle(c), toast)}>Share</button>
                  <Link className="btn secondary sm" to={`${c.verifyPath}?print=1`}>Save PDF</Link>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
