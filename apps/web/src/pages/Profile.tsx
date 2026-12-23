import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Loading } from "../Loading";
import { BackButton } from "../Back";
import { api, ApiError, isLoggedIn, moneyIn, naira } from "../api";
import { useApp } from "../App";
import { LevelStamp, TrustChip, type TrustChipData } from "../Trust";
import { StarRow, Stars } from "../Stars";
import { Logo } from "../Logo";
import { Avatar } from "../Avatar";

/** Earned portfolio: only work done and paid on Hourpay, and what hirers said about it. Nothing is uploaded. */
interface Summary {
  jobsDone: number; shifts: number; hours: number; hirers: number; repeatHirers: number; earnedKobo: number | null;
  rating: number | null; reviews: number; breakdown: { stars: number; count: number }[];
}
interface WorkDone {
  id: string; title: string; categoryName: string; place: string; days: number; hours: number; earnedKobo: number | null; completedAt: string;
  hirer: string; review: { rating: number; comment: string | null; at: string } | null;
}
interface MyProfile { handle: string; headline: string | null; bio: string | null; profilePublic: boolean; showFullName: boolean; showEarnings: boolean; sharePath: string; portfolio: Summary }
interface PublicProfileData {
  country: string;
  handle: string; name: string; avatarUrl?: string | null; headline: string | null; bio: string | null; verified: boolean; level: number; verifiedPlus: boolean; trust: (TrustChipData & { rating: number | null; reviews: number }) | null; city: string | null; state: string | null; memberSince: string;
  skills: { category: string; name: string; rateKobo: number; vetted: boolean; vettedUntil: string | null; jobs: number; rating: number | null }[];
  portfolio: { summary: Summary; jobs: WorkDone[] };
  asHirer: { hires: number; rating: number | null; reviews: number };
  training: { title: string; categoryName: string; business: string; businessId: string; completedAt: string }[];
  businesses: { id: string; name: string }[];
}
interface PublicBusinessData {
  country: string;
  id: string; name: string; about: string | null; website: string | null; city: string; state: string; address: string; cacRegistered: boolean; verifiedSince: string | null;
  offersTraining: boolean; offersAssessment: boolean; assessmentTrades: string[];
  programs: { id: string; title: string; description: string; mode: string; durationWeeks: number; priceKobo: number; categoryName: string; seatsLeft: number | null }[];
  stats: { trained: number; assessed: number };
}
const PROGRAM_MODE: Record<string, string> = { in_person: "In person", online: "Online", hybrid: "Hybrid" };
const errOf = (e: unknown, d: string) => (e as ApiError).problem?.title ?? d;

/** Share via the phone's share sheet (WhatsApp, etc.), falling back to copying the link. */
export async function shareLink(url: string, title: string, toast: (m: string) => void) {
  try {
    if (navigator.share) return await navigator.share({ title, text: title, url });
    await navigator.clipboard.writeText(url);
    toast("Link copied. Paste it in WhatsApp, Instagram or your CV");
  } catch (e) {
    if ((e as Error).name !== "AbortError") toast(url);
  }
}

/** My Profile → Profile: public page details, share link, and a preview of the earned portfolio. */
export function ProfileEditor() {
  const { me, reload, toast } = useApp();
  const [p, setP] = useState<MyProfile | null>(null);
  const [name, setName] = useState(me?.name ?? "");
  const [f, setF] = useState({ handle: "", headline: "", bio: "" });
  const load = () => api<MyProfile>("GET", "/v1/me/profile").then((x) => { setP(x); setF({ handle: x.handle, headline: x.headline ?? "", bio: x.bio ?? "" }); });
  useEffect(() => { load(); }, []);
  if (!me || !p) return <div className="card"><Loading as="form" /></div>;
  const url = `${location.origin}/p/${f.handle || p.handle}`;

  /** Each field saves on its own when you leave it; there is no Save button. */
  async function saveName() {
    if (!name.trim() || name === me!.name) return;
    try { await api("PUT", "/v1/me", { name }); await reload(); toast("Name saved"); }
    catch (e) { toast(errOf(e, "Couldn't save")); }
  }
  async function saveField(key: "headline" | "bio" | "handle") {
    const before = key === "handle" ? p!.handle : (p![key] ?? "");
    if (f[key] === before) return;
    if (key === "handle" && f.handle.length < 3) { setF({ ...f, handle: p!.handle }); toast("Your link needs at least 3 letters or numbers"); return; }
    try { await api("PUT", "/v1/me/profile", { [key]: f[key] }); await load(); toast(key === "handle" ? "Profile link updated" : "Saved"); }
    catch (e) { if (key === "handle") setF({ ...f, handle: p!.handle }); toast(errOf(e, "Couldn't save")); }
  }
  const setFlag = async (body: object) => { await api("PUT", "/v1/me/profile", body); load(); };
  const s = p.portfolio;

  return (
    <div className="card stack">
      <div className="row-between">
        <h2>Profile & portfolio</h2>
        <Link className="small" to={p.sharePath}>View public page</Link>
      </div>
      <p className="muted small mono">{me.phone} · only you see this</p>
      <label className="field"><span>Name</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} onBlur={saveName} /></label>
      <label className="field"><span>Headline</span><input className="input" maxLength={100} value={f.headline} onChange={(e) => setF({ ...f, headline: e.target.value })} onBlur={() => saveField("headline")} placeholder="e.g. Electrician · 8 years · solar installs too" /></label>
      <label className="field"><span>About you</span><textarea className="input" rows={4} maxLength={1000} value={f.bio} onChange={(e) => setF({ ...f, bio: e.target.value })} onBlur={() => saveField("bio")} placeholder="Your experience, the kind of work you love, tools you own, areas you cover" /></label>
      <p className="small muted">Changes save when you leave a field.</p>

      <div className="share-box">
        <div className="grow stack-tight">
          <b>Share your profile</b>
          <label className="share-link" aria-label="Your profile link: edit the part after /p/">
            <span className="small muted mono">{location.host}/p/</span>
            <input className="input mono sm" value={f.handle} maxLength={30}
              onChange={(e) => setF({ ...f, handle: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "") })}
              onBlur={() => saveField("handle")}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") { setF({ ...f, handle: p.handle }); } }} />
          </label>
        </div>
        <button className="btn primary sm" disabled={!p.profilePublic || f.handle !== p.handle} onClick={() => shareLink(url, `${me.name ?? "My"} on Hourpay`, toast)}>Share</button>
      </div>
      <label className="check"><input type="checkbox" checked={p.profilePublic} onChange={(e) => setFlag({ profilePublic: e.target.checked })} />
        <span><b>Public profile</b><br /><span className="muted small">Anyone with the link can see your skills, Vetted badges, work history, ratings and reviews, and training. Never your phone number or address.</span></span></label>
      <label className="check"><input type="checkbox" checked={p.showFullName} onChange={(e) => setFlag({ showFullName: e.target.checked })} />
        <span><b>Show my full name</b><br /><span className="muted small">Off: people see "{(me.name ?? "Your name").split(" ")[0]} {(me.name ?? "").split(" ").slice(-1)[0]?.[0] ?? ""}."</span></span></label>

      <label className="check"><input type="checkbox" checked={p.showEarnings} onChange={(e) => setFlag({ showEarnings: e.target.checked })} />
        <span><b>Show how much I've earned</b><br /><span className="muted small">Total and per job. Hirers trust a track record they can see. Off: only you see it.</span></span></label>

      <h3>Your portfolio</h3>
      <p className="muted small">Built automatically from jobs you finish and get paid for on Hourpay, and the ratings hirers give you. You can't add to it by hand, which is why hirers trust it.</p>
      {s.jobsDone === 0 ? (
        <div className="empty small"><b>No paid jobs yet</b><span className="muted">Finish your first job and ask the hirer to leave a review. It appears here and on your public page.</span><Link className="btn secondary sm" to="/jobs">Find work</Link></div>
      ) : (
        <div className="stat-row">
          <div><b className="mono">{s.jobsDone}</b><span>jobs done</span></div>
          <div><b className="mono">{s.hours}</b><span>hours</span></div>
          <div><b className="mono">{s.earnedKobo != null ? naira(s.earnedKobo) : "–"}</b><span>earned{p.showEarnings ? "" : " (hidden)"}</span></div>
          <div><b className="mono">{s.rating != null ? `★ ${s.rating.toFixed(1)}` : "–"}</b><span>{s.reviews} review{s.reviews === 1 ? "" : "s"}</span></div>
        </div>
      )}
    </div>
  );
}

/** The track record shown on a public profile: totals, the rating spread and every paid job with the hirer's review. */
function EarnedPortfolio({ summary: s, jobs, country }: { summary: Summary; jobs: WorkDone[]; country: string }) {
  const naira = moneyIn(country);
  if (s.jobsDone === 0) {
    return <section className="card"><h2>Work on Hourpay</h2><p className="muted small">No completed jobs yet. Jobs and reviews appear here as they're paid.</p></section>;
  }
  const max = Math.max(1, ...s.breakdown.map((b) => b.count));
  return (
    <section className="stack">
      <h2>Work on Hourpay</h2>
      <p className="muted small">Every job here was booked, done and paid through Hourpay. Ratings come only from the hirers who paid.</p>
      <div className="stat-row">
        <div><b className="mono">{s.jobsDone}</b><span>jobs done</span></div>
        <div><b className="mono">{s.hours}</b><span>hours worked</span></div>
        {s.earnedKobo != null && <div><b className="mono">{naira(s.earnedKobo)}</b><span>earned</span></div>}
        <div><b className="mono">{s.hirers}</b><span>hirers{s.repeatHirers ? ` · ${s.repeatHirers} came back` : ""}</span></div>
      </div>
      {s.reviews > 0 && (
        <div className="card rating-card">
          <div className="rating-big"><b className="mono">{s.rating!.toFixed(1)}</b><StarRow rating={s.rating!} /><span className="small muted">{s.reviews} review{s.reviews === 1 ? "" : "s"}</span></div>
          <ul className="rating-bars">
            {s.breakdown.map((b) => (
              <li key={b.stars}><span className="small mono">{b.stars}★</span><span className="bar"><i style={{ width: `${(b.count / max) * 100}%` }} /></span><span className="small mono muted">{b.count}</span></li>
            ))}
          </ul>
        </div>
      )}
      <ol className="work-history">
        {jobs.map((j) => (
          <li key={j.id} className="card stack-tight">
            <div className="row-between">
              <div><b>{j.title}</b><div className="small muted">{j.categoryName} · {j.place} · {new Date(j.completedAt).toLocaleDateString("en-NG", { month: "short", year: "numeric" })}</div></div>
              <span className="stamp approved">Paid</span>
            </div>
            <div className="small mono">{j.days} day{j.days === 1 ? "" : "s"} · {j.hours} h{j.earnedKobo != null ? ` · ${naira(j.earnedKobo)} earned` : ""}</div>
            {j.review ? (
              <blockquote className="review">
                <StarRow rating={j.review.rating} />
                {j.review.comment && <p>"{j.review.comment}"</p>}
                <footer className="small muted">{j.hirer}, hirer</footer>
              </blockquote>
            ) : <p className="small muted">Not reviewed yet</p>}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Minimal frame for pages people open from a shared link, logged in or not. */
export function PublicFrame({ children, cta }: { children: React.ReactNode; cta: string }) {
  return (
    <div className="public">
      <header className="topbar">
        <Link to="/" className="logo" aria-label="Hourpay home"><Logo height={28} /></Link>
        <Link className="btn primary sm" to={isLoggedIn() ? "/" : "/login"}>{isLoggedIn() ? "Open app" : cta}</Link>
      </header>
      <main className="public-main"><BackButton to="/" onlyWithHistory />{children}</main>
      <footer className="fine center-text">Hourpay verifies identity with a national ID and a live face check. Vetted badges mean the person passed Hourpay's skills assessment for that trade.</footer>
    </div>
  );
}

export function PublicProfile() {
  const { handle } = useParams();
  const [p, setP] = useState<PublicProfileData | null>(null);
  const [missing, setMissing] = useState(false);
  const [toastMsg, setToastMsg] = useState("");
  useEffect(() => { api<PublicProfileData>("GET", `/v1/public/profiles/${handle}`).then(setP).catch(() => setMissing(true)); }, [handle]);
  useEffect(() => { if (p) document.title = `${p.name}${p.headline ? ` · ${p.headline}` : ""} | Hourpay`; return () => { document.title = "Hourpay"; }; }, [p]);
  if (missing) return <PublicFrame cta="Join Hourpay"><div className="empty"><h3>Profile not found</h3><p className="muted">The link may be wrong, or this person has made their profile private.</p></div></PublicFrame>;
  if (!p) return <PublicFrame cta="Join Hourpay"><Loading as="detail" /></PublicFrame>;
  const anyVetted = p.skills.some((s) => s.vetted);
  return (
    <PublicFrame cta="Hire on Hourpay">
      <section className="profile-hero card">
        <Avatar name={p.name} url={p.avatarUrl} size="xl" />
        <div className="grow stack-tight">
          <h1>{p.name}</h1>
          {p.headline && <p className="strong">{p.headline}</p>}
          <p className="small muted">{[p.city && `${p.city}, ${p.state}`, `On Hourpay since ${new Date(p.memberSince).toLocaleDateString("en-NG", { month: "short", year: "numeric" })}`].filter(Boolean).join(" · ")}</p>
          <div className="chips">
            {p.verifiedPlus ? <LevelStamp level={3} /> : p.verified && <span className="stamp verified">ID verified</span>}
            <TrustChip t={p.trust} />
            {anyVetted && <span className="stamp vetted">Vetted</span>}
          </div>
          {p.portfolio.summary.jobsDone > 0 && (
            <p className="small"><Stars rating={p.portfolio.summary.rating} reviews={p.portfolio.summary.reviews} /> · <b>{p.portfolio.summary.jobsDone}</b> job{p.portfolio.summary.jobsDone === 1 ? "" : "s"} done on Hourpay</p>
          )}
        </div>
        <button className="btn secondary sm" onClick={() => shareLink(location.href, `${p.name} on Hourpay`, (m) => { setToastMsg(m); setTimeout(() => setToastMsg(""), 3000); })}>Share</button>
      </section>


      {p.bio && <section className="card"><h2>About</h2><p className="prewrap">{p.bio}</p></section>}

      {p.skills.length > 0 && (
        <section className="card stack">
          <h2>Skills</h2>
          <ul className="ledger">
            {p.skills.map((s) => (
              <li key={s.category}>
                <div><span><b>{s.name}</b> {s.vetted && <span className="stamp vetted" title={s.vettedUntil ? `Valid until ${new Date(s.vettedUntil).toLocaleDateString("en-NG")}` : undefined}>Vetted</span>}</span>
                  <span className="small muted">{s.jobs ? <>{s.jobs} job{s.jobs === 1 ? "" : "s"}{s.rating != null ? <> · ★ {s.rating.toFixed(1)}</> : ""}</> : "No jobs yet"}</span></div>
                <span className="mono">{naira(s.rateKobo, { perHour: true, country: p.country })}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {(p.skills.length > 0 || p.portfolio.summary.jobsDone > 0) && <EarnedPortfolio {...p.portfolio} country={p.country} />}
      {p.asHirer.hires > 0 && (
        <section className="card stack-tight">
          <h2>As a hirer</h2>
          <p className="small">{p.asHirer.hires} booking{p.asHirer.hires === 1 ? "" : "s"} paid through Hourpay · <Stars rating={p.asHirer.rating} reviews={p.asHirer.reviews} empty="no worker reviews yet" /></p>
        </section>
      )}

      {p.training.length > 0 && (
        <section className="card stack">
          <h2>Training completed</h2>
          <ul className="ledger">
            {p.training.map((t) => (
              <li key={t.title + t.completedAt}><div><b>{t.title}</b><span className="small muted">{t.categoryName} · <Link to={`/b/${t.businessId}`}>{t.business}</Link></span></div><span className="small muted">{new Date(t.completedAt).getFullYear()}</span></li>
            ))}
          </ul>
        </section>
      )}
      {p.businesses.length > 0 && <p className="small">Runs {p.businesses.map((b, i) => <span key={b.id}>{i > 0 && ", "}<Link to={`/b/${b.id}`}>{b.name}</Link></span>)}</p>}
      {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
    </PublicFrame>
  );
}

export function PublicBusiness() {
  const { id } = useParams();
  const [b, setB] = useState<PublicBusinessData | null>(null);
  const [missing, setMissing] = useState(false);
  const [toastMsg, setToastMsg] = useState("");
  useEffect(() => { api<PublicBusinessData>("GET", `/v1/public/businesses/${id}`).then(setB).catch(() => setMissing(true)); }, [id]);
  useEffect(() => { if (b) document.title = `${b.name} | Hourpay`; return () => { document.title = "Hourpay"; }; }, [b]);
  if (missing) return <PublicFrame cta="Join Hourpay"><div className="empty"><h3>Business not found</h3><p className="muted">It may not be verified yet.</p></div></PublicFrame>;
  if (!b) return <PublicFrame cta="Join Hourpay"><Loading as="detail" /></PublicFrame>;
  return (
    <PublicFrame cta="Join Hourpay">
      <section className="profile-hero card">
        <div className="avatar xl" aria-hidden="true">{b.name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase()}</div>
        <div className="grow stack-tight">
          <h1>{b.name}</h1>
          <p className="small muted">{b.address}, {b.city}, {b.state}</p>
          <div className="chips">
            <span className="stamp verified">Registration checked</span>
            {b.offersTraining && <span className="chip">Training</span>}
            {b.offersAssessment && <span className="chip">Assessment centre</span>}
          </div>
          {b.website && <a className="small" href={b.website} target="_blank" rel="noopener noreferrer nofollow">{new URL(b.website).hostname} ↗</a>}
        </div>
        <button className="btn secondary sm" onClick={() => shareLink(location.href, `${b.name} on Hourpay`, (m) => { setToastMsg(m); setTimeout(() => setToastMsg(""), 3000); })}>Share</button>
      </section>
      <div className="stat-row">
        <div><b className="mono">{b.stats.trained}</b><span>learners trained</span></div>
        <div><b className="mono">{b.stats.assessed}</b><span>assessments run</span></div>
        <div><b className="mono">{b.programs.length}</b><span>courses</span></div>
      </div>
      {b.about && <section className="card"><h2>About</h2><p className="prewrap">{b.about}</p></section>}
      {b.programs.length > 0 && (
        <section className="stack">
          <h2>Courses</h2>
          {b.programs.map((p) => (
            <article key={p.id} className="card stack program">
              <div className="row-between"><div><p className="overline">{p.categoryName}</p><h3>{p.title}</h3></div><div className="mono strong">{p.priceKobo ? naira(p.priceKobo, { country: b.country }) : "Free"}</div></div>
              <p className="small muted">{PROGRAM_MODE[p.mode]} · {p.durationWeeks} weeks{p.seatsLeft !== null ? ` · ${p.seatsLeft} seats left` : ""}</p>
              <p className="small">{p.description}</p>
              <Link className="btn primary" to={isLoggedIn() ? "/grow?tab=learn" : "/login"}>Enrol on Hourpay</Link>
            </article>
          ))}
        </section>
      )}
      {b.assessmentTrades.length > 0 && <section className="card"><h2>Assesses</h2><p className="small">Approved Hourpay assessment centre for: {b.assessmentTrades.join(", ")}.</p></section>}
      {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
    </PublicFrame>
  );
}
