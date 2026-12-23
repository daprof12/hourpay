import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Loading } from "../Loading";
import { BackButton } from "../Back";
import { amountText, api, ApiError, areaExample, RegionWord, currencyWord, fixedGross, koboOf, moneyIn, moneySteps, naira, price, symbolOf, when, type PayType } from "../api";
import { AddMoney } from "../PayIn";
import { useApp, usePosition } from "../App";
import type { Job } from "./Worker";
import { CountryNote } from "../Country";
import { useLocationSearch, useStates } from "../Location";
import { MarketPulse } from "../Insights";
import { SkillPicker, catOptions } from "../Skills";
import { Countdown, LevelStamp, TrustChip, type TrustChipData } from "../Trust";
import { Stars } from "../Stars";
import { MessageButton } from "./Messages";
import { Avatar } from "../Avatar";
import { GigsBrowse } from "./Gigs";
import { pctText, useFees } from "../fees";
import { AddMedia, MediaGrid, removeMedia, uploadMedia, type MediaItem } from "../Media";

interface HireCard { id: string; name: string; avatarUrl: string | null; kycLevel: number; acceptsCash: boolean;
  skills: { category: string; categoryName: string; rateKobo: number; vetted: boolean; highSafety: boolean; needsVerifiedPlus: boolean }[] }
interface Category { slug: string; name: string; group: string; highSafety: boolean; rateFloorKobo: number; remoteOk?: boolean }
interface Offer { id: string; workerId: string; workerName: string; avatarUrl?: string | null; kycLevel: number; vettedUntil: string | null; shiftsDone: number; jobsDone: number; rating: number | null; reviews: number; handle: string | null; rateKobo: number; deltaKobo: number; round: number; lastActor: string; status: string; expiresAt: string; countersLeft: number; yourTurn: boolean; trust: TrustChipData | null; fit?: { score: number; reasons: string[] }; trainedByYou?: boolean }

export function PostJob() {
  const { toast, me } = useApp();
  const steps = moneySteps();
  const fees = useFees();
  const nav = useNavigate();
  const pos = usePosition();
  const [params] = useSearchParams();
  const states = useStates();
  const [cats, setCats] = useState<Category[]>([]);
  const [step, setStep] = useState(1);
  const [prompt, setPrompt] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [f, setF] = useState({
    category: params.get("category") ?? "electrician", customSkill: params.get("skill") ?? "", title: "", description: "", aiDrafted: false, area: "", address: "",
    state: "", city: "", rateKobo: Number(params.get("rate")) || steps.startRate, hoursPerDay: 6, days: 1, headcount: 1, paymentRule: "auto", startsAt: tomorrow9(), vettedOnly: false,
    payType: "hourly" as PayType,
    paymentMethod: "wallet" as "wallet" | "cash" | "transfer",
    workMode: (params.get("work") === "remote" ? "remote" : "onsite") as "onsite" | "remote",
    proofRequired: false,
  });
  // Photos, videos or a plan of the work: uploaded once the job is saved.
  const [files, setFiles] = useState<File[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<Category[]>("GET", "/v1/categories").then(setCats); }, []);
  // Direct hire from Nearby workers (?worker=<id>): the job goes only to that worker, in one of their skills.
  const workerId = params.get("worker");
  const [hw, setHw] = useState<HireCard | null>(null);
  const [hwErr, setHwErr] = useState("");
  useEffect(() => {
    if (!workerId) return;
    api<HireCard>("GET", `/v1/workers/${workerId}/hire-card`).then((c) => {
      setHw(c);
      const s = c.skills.find((x) => x.category === params.get("category")) ?? c.skills.find((x) => !x.needsVerifiedPlus) ?? c.skills[0];
      setF((x) => ({ ...x, category: s.category, rateKobo: s.rateKobo, headcount: 1, vettedOnly: false, customSkill: "" }));
    }).catch(() => setHwErr("This worker isn't available to hire right now."));
  }, [workerId]);
  const hwSkill = hw?.skills.find((s) => s.category === f.category);
  // Prefill the job's state/city from GPS, else from the hirer's last known area. They can change it.
  useEffect(() => {
    const fill = (p: { state: string; city: string } | null) => p && setF((x) => (x.state ? x : { ...x, state: p.state, city: p.city }));
    if (pos.real) api("GET", `/v1/locations/resolve?lat=${pos.lat}&lng=${pos.lng}`).then(fill).catch(() => {});
    else if (pos.status === "off") api("GET", "/v1/me/location-prefs").then((p) => fill(p.here ?? null)).catch(() => {});
  }, [pos.real, pos.lat, pos.lng, pos.status]);
  const cityList = states.find((x) => x.state === f.state)?.cities ?? [];
  const set = (k: keyof typeof f, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  const cat = cats.find((c) => c.slug === f.category);
  const isCustom = f.category === "custom";
  const remote = f.workMode === "remote";
  // Remote: only skills that can be done online (never home, family, driving or security work).
  const canRemote = isCustom || !!cat?.remoteOk;
  const hourFloor = cat?.rateFloorKobo ?? steps.fallbackFloor;
  const fixed = f.payType === "fixed";
  const hours = f.hoursPerDay * f.days;
  // A fixed price can't work out below the hourly floor for the hours expected (same rule as the server).
  const floor = fixed ? Math.ceil((hourFloor * hours) / 100) * 100 : hourFloor;
  const stepKobo = fixed ? steps.fixed : steps.hour;
  const [rateText, setRateText] = useState("");
  const setRate = (k: number) => { set("rateKobo", k); setRateText(""); };
  /** Switching keeps the money about the same: hourly × hours ⇄ price ÷ hours. */
  function setPayType(t: PayType) {
    if (t === f.payType) return;
    const k = t === "fixed" ? Math.ceil((f.rateKobo * hours) / steps.roundFixed) * steps.roundFixed : Math.max(hourFloor, Math.round(f.rateKobo / hours / steps.hour) * steps.hour);
    setF((x) => ({ ...x, payType: t, rateKobo: k }));
    setRateText("");
  }
  const gross = (fixed ? fixedGross(f.rateKobo, f.days) : Math.round(f.rateKobo * f.hoursPerDay * f.days)) * f.headcount;
  const fee = Math.round((gross * fees.employerPct) / 100);
  const direct = f.paymentMethod !== "wallet";
  // Cash/transfer: no escrow. Prepaid: only the 10% fee now. In cash: nothing now; the fee goes in the daily cash.
  const payNow = direct ? fee : gross + fee;
  const dayGross = fixed ? Math.round(f.rateKobo / f.days) : Math.round(f.rateKobo * f.hoursPerDay);
  const dayHand = dayGross;
  // Cash/transfer job saved but the wallet couldn't cover the fee: show the hirer's Hourpay account to transfer it to.
  // Wallet first: if it can't cover the job (or a cash job's service fee), add just the difference, then it's funded on return.
  const [awaitingFee, setAwaitingFee] = useState<{ jobId: string; feeKobo: number; fee: boolean } | null>(null);
  const capKobo = me?.limits.cashDailyCapKobo ?? 50_000_00;
  const overCap = direct && dayHand > capKobo;

  async function draft() {
    setDrafting(true);
    setErr("");
    try {
      const r = await api<{ draft: { title: string; summary: string; responsibilities: string[]; skills: string[]; suggestedHoursPerDay: number; safetyNotes: string[]; flags: string[] }; source: string }>(
        "POST", "/v1/jobs/ai-draft", { category: f.category, customSkill: isCustom ? f.customSkill : undefined, prompt, area: f.area || undefined });
      const d = r.draft;
      const text = [d.summary, "", "Tasks and responsibilities:", ...d.responsibilities.map((x) => `• ${x}`), "", `Skills: ${d.skills.join(", ")}`,
        ...(d.safetyNotes.length ? ["", "Safety:", ...d.safetyNotes.map((x) => `• ${x}`)] : [])].join("\n");
      setF((x) => ({ ...x, title: d.title.slice(0, 80), description: text, aiDrafted: true, hoursPerDay: Math.min(12, Math.max(1, Math.round(d.suggestedHoursPerDay * 2) / 2)) }));
      if (d.flags.length) toast(`Please review: ${d.flags.join(", ").replace(/_/g, " ")}`);
      else toast(r.source === "ai" ? "Draft ready. Please review and edit" : "Template draft ready. Please edit");
    } catch (e) {
      setErr((e as ApiError).problem?.title ?? "Couldn't draft");
    } finally {
      setDrafting(false);
    }
  }

  async function publish() {
    setErr("");
    setBusy(true);
    try {
      const pin = pos.real ? { lat: pos.lat, lng: pos.lng } : {}; // no GPS: server uses the chosen city's centre (remote: reports only)
      const job = await api<Job>("POST", "/v1/jobs", { ...f, ...pin, inviteWorkerId: hw?.id, customSkill: isCustom ? f.customSkill : undefined, vettedOnly: f.vettedOnly && !isCustom, state: f.state || undefined, city: f.city || undefined, startsAt: new Date(f.startsAt).toISOString() });
      // Before funding, so workers who get the alert see the files.
      const failed: string[] = [];
      for (const file of files) {
        await uploadMedia(`/v1/media?${new URLSearchParams({ target: "job", id: job.id, name: file.name.slice(0, 120) })}`, file).catch(() => failed.push(file.name));
      }
      if (failed.length) toast(`${failed.join(", ")} couldn't be added. Add ${failed.length > 1 ? "them" : "it"} from My jobs`);
      try {
        await api("POST", `/v1/jobs/${job.id}/fund`);
        toast(hw ? `Sent to ${endSentence(hw.name)} They have 24 hours to accept, counter or decline` : remote ? "Job funded and live. Workers with this skill across Nigeria are being notified" : f.paymentMethod === "wallet" ? "Job funded and live. Workers nearby are being notified" : "Job live. Workers who take cash and transfer jobs are being notified");
      } catch (e) {
        const p = (e as ApiError).problem as any;
        if (p?.code === "insufficient_funds" && p.shortByKobo) { setAwaitingFee({ jobId: job.id, feeKobo: p.shortByKobo, fee: !!p.payIn }); return; }
        toast(p?.title ?? "Saved as draft. Fund it to go live");
      }
      nav("/hire");
    } catch (e) {
      setErr((e as ApiError).problem?.title ?? "Couldn't post the job");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <BackButton to={hw ? "/hire/workers" : "/hire"} label={hw ? "Nearby" : "My jobs"} />
      <div className="page-head"><h1>{hw ? `Hire ${hw.name}` : "Post a job"}</h1><span className="chip mono">Step {step} of 3</span></div>
      {workerId && hwErr && <p className="banner danger">{hwErr} <Link to="/hire/workers">See other workers</Link></p>}
      {hw && (
        <div className="card row direct-hire">
          <Avatar name={hw.name} url={hw.avatarUrl} size="lg" />
          <p className="small grow"><b>Only {hw.name} sees this job.</b> It isn't listed for other workers. They get 24 hours to accept, counter or decline. If they say no, you can open it to everyone or cancel it and get your money back.</p>
        </div>
      )}
      {step === 1 && (
        <div className="card stack">
          <div className="seg block" role="group" aria-label="Where the work happens">
            <button aria-pressed={!remote} onClick={() => set("workMode", "onsite")}>On-site · at a place</button>
            <button aria-pressed={remote} onClick={() => setF((x) => ({ ...x, workMode: "remote", paymentMethod: "wallet" }))}>Remote · online</button>
          </div>
          {remote && <p className="muted small">Remote jobs reach workers with this skill anywhere in your country. There's no address or door check: the worker clocks in online and sends a work log you approve before they're paid. Paid through the Hourpay wallet only.</p>}
          {remote && !canRemote && cat && <p className="banner warn">{cat.name} is on-site work. Pick a skill that can be done online (design, writing, tech, admin, tutoring…), or switch to On-site.</p>}
          {hw ? (
            <label className="field"><span>Which of {hw.name}'s skills?</span>
              <select className="input" value={f.category} onChange={(e) => { const s = hw.skills.find((x) => x.category === e.target.value)!; setF((x) => ({ ...x, category: s.category, rateKobo: s.rateKobo })); }}>
                {hw.skills.map((s) => <option key={s.category} value={s.category} disabled={s.needsVerifiedPlus}>{s.categoryName} · {naira(s.rateKobo, { perHour: true })}{s.vetted ? " · Vetted" : ""}{s.needsVerifiedPlus ? " (needs Verified+)" : ""}</option>)}
              </select>
            </label>
          ) : isCustom ? (
            <div className="custom-skill stack-tight">
              <label className="field"><span>Skill you need <span className="chip">Custom request</span></span>
                <input className="input" value={f.customSkill} maxLength={60} autoFocus onChange={(e) => set("customSkill", e.target.value)} placeholder="e.g. Sewing machine repair engineer" />
              </label>
              <p className="muted small">It's not on our skills list yet, so every verified worker near the job sees it and can offer. Set the hourly rate you're willing to pay in step 3. There's no Hourpay skills test for it yet: ask about their experience in chat before you confirm.</p>
              <button className="linklike small" onClick={() => setF((x) => ({ ...x, category: "electrician", customSkill: "" }))}>← Pick from the skills list instead</button>
            </div>
          ) : (
            <SkillPicker label="What do you need done?" options={catOptions(cats)} value={f.category} onChange={(c) => set("category", c)} placeholder="Search: electrician, cleaner, sewing machine repair…"
              onCustom={(text) => setF((x) => ({ ...x, category: "custom", customSkill: text, vettedOnly: false }))} />
          )}
          {!isCustom && !hw && <p className="muted small">Can't find it? Type the skill and choose <b>Request "…"</b> to post a custom request.</p>}
          {cat?.highSafety && !hw && <p className="banner warn">Home/family role: only <b>Verified+</b> workers can apply (ID, face, address, own bank account and two guarantors). They do a face check at every clock-in and you confirm them at the door.</p>}
          {!isCustom && !hw && <label className="check">
            <input type="checkbox" checked={f.vettedOnly} onChange={(e) => setF((x) => ({ ...x, vettedOnly: e.target.checked }))} />
            <span><b>Only vetted workers</b> <span className="stamp vetted">Vetted</span><br /><span className="muted small">Only workers who passed Hourpay's skills assessment for this trade can send offers. Fewer offers, less screening for you.</span></span>
          </label>}
          <label className="field"><span>Describe it in your own words</span>
            <textarea className="input" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={isCustom ? "e.g. My industrial Juki sewing machine skips stitches and the motor is noisy" : "e.g. Rewire my 3-bedroom flat and change the DB box"} />
          </label>
          <button className="btn secondary" onClick={draft} disabled={drafting || prompt.trim().length < 5}>{drafting ? "Drafting…" : "✦ Draft with AI"}</button>
          <label className="field"><span>Title</span><input className="input" value={f.title} maxLength={80} onChange={(e) => set("title", e.target.value)} /></label>
          <label className="field"><span>Description {f.aiDrafted && <span className="chip">AI draft · please review</span>}</span>
            <textarea className="input" rows={8} value={f.description} onChange={(e) => set("description", e.target.value)} />
          </label>
          <div className="field">
            <span>Photos, videos or a plan of the work (optional)</span>
            <p className="small muted">Show the broken part, the space or what you want. Workers price it better and fewer things go wrong. The location is taken out of photos.</p>
            {files.length > 0 && <ul className="file-list small">{files.map((x, i) => <li key={i}><span>{x.name}</span><span className="muted">{(x.size / 1_000_000).toFixed(1)} MB</span><button type="button" className="linklike" onClick={() => setFiles((l) => l.filter((_, j) => j !== i))}>Remove</button></li>)}</ul>}
            {files.length < 10 && <label className="btn secondary">Add photos, videos or a PDF<input type="file" hidden multiple accept="image/*,video/*,application/pdf" onChange={(e) => { const add = [...(e.target.files ?? [])]; setFiles((l) => [...l, ...add].slice(0, 10)); e.target.value = ""; }} /></label>}
          </div>
          {!remote && <label className="check">
            <input type="checkbox" checked={f.proofRequired} onChange={(e) => setF((x) => ({ ...x, proofRequired: e.target.checked }))} />
            <span><b>Ask for before and after photos</b><br /><span className="muted small">The worker adds photos or a video of the finished work before clocking out. If there's a problem, support compares them with yours.</span></span>
          </label>}
          <button className="btn primary lg" disabled={f.title.length < 5 || f.description.length < 20 || (isCustom && f.customSkill.trim().length < 3) || (remote && !canRemote)} onClick={() => setStep(2)}>Next: {remote ? "when" : "when & where"}</button>
        </div>
      )}
      {step === 2 && (
        <div className="card stack">
          {!remote && <>
          <label className="field"><span>Area (shown to workers)</span><input className="input" value={f.area} onChange={(e) => set("area", e.target.value)} placeholder={areaExample()} /></label>
          <label className="field"><span>Exact address (private until you confirm a worker)</span><input className="input" value={f.address} onChange={(e) => set("address", e.target.value)} placeholder="House number, street, landmark" /></label>
          </>}
          {remote && <p className="small"><span className="chip remote">Remote</span> Your state and city are only used for Hourpay's reports. Workers see "Remote".</p>}
          <div className="grid2">
            <label className="field"><span>{RegionWord()}</span>
              <select className="input" value={f.state} onChange={(e) => setF((x) => ({ ...x, state: e.target.value, city: "" }))}>
                <option value="">Choose…</option>
                {states.map((x) => <option key={x.state} value={x.state}>{x.state}</option>)}
              </select>
            </label>
            <label className="field"><span>City / area</span>
              <select className="input" value={f.city} disabled={!f.state} onChange={(e) => set("city", e.target.value)}>
                <option value="">Choose…</option>
                {cityList.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
          </div>
          {!remote && <p className="muted small">{pos.real ? "📍 The job pin is your current location, so nearby workers see the right distance." : "Location is off, so the job pin is the centre of the city you choose. Turn on location for a precise pin."}</p>}
          <label className="field"><span>Start</span><input className="input" type="datetime-local" value={f.startsAt} onChange={(e) => set("startsAt", e.target.value)} /></label>
          <div className="grid2">
            <Stepper label="Hours per day" value={f.hoursPerDay} step={0.5} min={1} max={12} onChange={(v) => set("hoursPerDay", v)} />
            <Stepper label="Days" value={f.days} step={1} min={1} max={60} onChange={(v) => set("days", v)} />
            {!hw && <Stepper label="Workers needed" value={f.headcount} step={1} min={1} max={50} onChange={(v) => set("headcount", v)} />}
          </div>
          <div className="row"><button className="btn ghost" onClick={() => setStep(1)}>Back</button><button className="btn primary grow lg" disabled={(!remote && (f.area.length < 2 || f.address.length < 5)) || (!pos.real && !f.city)} onClick={() => { if (f.rateKobo < floor) setRate(floor); setStep(3); }}>Next: pay</button></div>
        </div>
      )}
      {step === 3 && (
        <div className="card stack">
          <div className="seg block" role="group" aria-label="How you pay">
            <button aria-pressed={!fixed} onClick={() => setPayType("hourly")}>Per hour</button>
            <button aria-pressed={fixed} onClick={() => setPayType("fixed")}>Fixed price</button>
          </div>
          <span className="field-label">{fixed ? `Price for the whole job${f.headcount > 1 ? " (each worker)" : ""}` : "Rate per hour"}</span>
          <div className="money-field">
            <button aria-label={`Decrease ${naira(stepKobo)}`} onClick={() => setRate(Math.max(floor, f.rateKobo - stepKobo))}>−</button>
            <input className="val mono" inputMode="decimal" aria-label={`${fixed ? "Price for the whole job" : "Rate per hour"} in ${currencyWord()}`}
              value={rateText || naira(f.rateKobo)}
              onFocus={(e) => { setRateText(String(f.rateKobo / 100)); requestAnimationFrame(() => e.target.select()); }}
              onChange={(e) => { const d = amountText(e.target.value); setRateText(d || "0"); if (d) set("rateKobo", koboOf(d)); }}
              onBlur={() => { setRate(Math.max(floor, f.rateKobo)); }} />
            <button aria-label={`Increase ${naira(stepKobo)}`} onClick={() => setRate(f.rateKobo + stepKobo)}>+</button>
          </div>
          <p className="muted small">Tap the amount to type it. {isCustom ? "Specialist skills often pay more: set what you'd pay a good one." : ""} {fixed
            ? <>One price however long it takes{f.days > 1 ? `, paid in ${f.days} equal daily parts as each day is approved` : ", paid once you approve the day"}. Minimum {naira(floor)} for {hours} h (about {naira(Math.round(f.rateKobo / hours))}/h).</>
            : <>Minimum {naira(floor)}/h.</>}</p>
          <div className="field"><span>How will you pay the worker?</span>
            <div className="seg nocap" role="group" aria-label="Payment method">
              {(remote ? ["wallet"] as const : ["wallet", "cash", "transfer"] as const).map((m) => <button key={m} type="button" aria-pressed={f.paymentMethod === m} disabled={!!hw && !hw.acceptsCash && m !== "wallet"} onClick={() => set("paymentMethod", m)}>{m === "wallet" ? "Hourpay wallet" : m === "cash" ? "Cash" : "Bank transfer"}</button>)}
            </div>
          </div>
          {hw && !hw.acceptsCash && <p className="small muted">{hw.name} only takes jobs paid through the Hourpay wallet.</p>}
          {hwSkill && <p className="small muted">{hw!.name} asks {naira(hwSkill.rateKobo, { perHour: true })} for {hwSkill.categoryName.toLowerCase()}.{f.payType === "hourly" && f.rateKobo < hwSkill.rateKobo ? " Offering less is fine, but they may counter." : ""}</p>}
          {direct && <p className="small muted">You pay the worker yourself. Hourpay's {pctText(fees.employerPct)} service fee (<span className="mono">{naira(fee)}</span>) is paid now, from your wallet{me?.country.code === "GH" ? "" : " or by a transfer to your Hourpay account"}. Days that don't happen are refunded to your wallet.</p>}
          {!direct && <label className="field"><span>When should workers be paid?</span>
            <select className="input" value={f.paymentRule} onChange={(e) => set("paymentRule", e.target.value)}>
              <option value="auto">Auto-pay 24 h after each shift (unless I dispute)</option>
              <option value="daily">I approve each day's hours</option>
            </select>
          </label>}
          <div className="sum">
            <span>{fixed ? `${f.headcount} × fixed price` : `${f.headcount} × ${f.hoursPerDay} h × ${f.days} days`}</span><span className="mono">{naira(gross)}</span>
            <span>Service fee ({pctText(fees.employerPct)})</span><span className="mono">{naira(fee)}</span>
            {direct && <><span>Paid to the worker by {f.paymentMethod}</span><span className="mono">−{naira(gross)}</span></>}
            <span className="strong">You pay in the app now</span><span className="mono strong">{naira(payNow)}</span>
          </div>
          {direct ? (
            <>
              <p className="banner warn small">No escrow: at the end of each day you pay the worker <b className="mono">{naira(dayHand)}</b>{f.headcount > 1 ? " each" : ""} for a full day by {f.paymentMethod}, then tap "I've paid" and they confirm. If a worker reports they weren't paid and it's confirmed, it counts against you, and after two you can only pay through the wallet. Hourpay can't recover money paid outside the app.</p>
              {overCap && <p className="err small">Cash and transfer are for days up to {naira(capKobo)} per worker. Use the Hourpay wallet for this job.</p>}
            </>
          ) : <p className="muted small">Money is held in escrow and only released for {fixed ? "approved days" : "approved hours"}. Unused money comes back to your wallet.</p>}
          {awaitingFee && (
            <div className="card stack-sm">
              <b>Saved. Your wallet is <span className="mono">{naira(awaitingFee.feeKobo)}</span> short{awaitingFee.fee ? ` of the ${pctText(fees.employerPct)} service fee` : ""}</b>
              <AddMoney amountKobo={awaitingFee.feeKobo} returnTo={`/hire?fund=${awaitingFee.jobId}`} />
              <span className="small muted">When it's added we publish the job for you. Or leave it: it waits in My jobs as a draft.</span>
            </div>
          )}
          {err && <p className="err" role="alert">{err}</p>}
          {!awaitingFee && <div className="row"><button className="btn ghost" onClick={() => setStep(2)}>Back</button><button className="btn accent grow lg" onClick={publish} disabled={busy || overCap}>{busy ? "Publishing…" : payNow ? <>{direct ? "Pay fee" : "Fund"} & {hw ? `send to ${hw.name}` : "publish"} · <span className="mono">{naira(payNow)}</span></> : hw ? `Send to ${hw.name}` : "Publish"}</button></div>}
        </div>
      )}
    </section>
  );
}

function Stepper({ label, value, step, min, max, onChange }: { label: string; value: number; step: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <div className="field"><span>{label}</span>
      <div className="money-field small">
        <button aria-label={`Decrease ${label}`} onClick={() => onChange(Math.max(min, value - step))}>−</button>
        <div className="val mono">{value}</div>
        <button aria-label={`Increase ${label}`} onClick={() => onChange(Math.min(max, value + step))}>+</button>
      </div>
    </div>
  );
}

/** "Emeka O." ends a sentence already; "Emeka" needs the full stop. */
const endSentence = (name: string) => (name.endsWith(".") ? name : `${name}.`);
type MyJob = Job & { pendingOffers: number; offersWaiting: number; offersTotal: number;
  directHire: { workerId: string; workerName: string } | null; invite: { status: string; turn: "worker" | "hirer" | null } | null;
  closed?: { at: string; reason: string | null } | null };

/** The hirer's photos, videos and plans on a job, and whether proof is asked: change them while the job is open. */
function JobFiles({ jobId, remote }: { jobId: string; remote: boolean }) {
  const { toast } = useApp();
  const [open, setOpen] = useState(false);
  const [d, setD] = useState<{ media: MediaItem[]; proofRequired: boolean } | null>(null);
  const load = () => api<Job>("GET", `/v1/jobs/${jobId}`).then((j) => setD({ media: j.media ?? [], proofRequired: !!j.proofRequired }));
  useEffect(() => { if (open && !d) load(); }, [open]);
  return (
    <details className="job-files" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="small">Photos, videos and proof</summary>
      {d && (
        <div className="stack-sm">
          <MediaGrid items={d.media} empty="No files yet." onRemove={(m) => window.confirm("Remove this file?") && removeMedia(m).then(load)} />
          {d.media.length < 10 && <AddMedia target="job" id={jobId} label="Add photos, videos or a PDF" onAdded={() => { toast("Added. Workers see it with the job"); load(); }} />}
          {!remote && <label className="check small">
            <input type="checkbox" checked={d.proofRequired} onChange={(e) => api("PATCH", `/v1/jobs/${jobId}/proof`, { required: e.target.checked }).then(load, (x) => toast((x as ApiError).problem?.title ?? "Couldn't change it"))} />
            <span>Ask for before and after photos (the worker adds them before clocking out)</span>
          </label>}
        </div>
      )}
    </details>
  );
}

export function MyJobs() {
  const { toast } = useApp();
  const [params, setParams] = useSearchParams();
  const [short, setShort] = useState<{ jobId: string; kobo: number } | null>(null);
  const [jobs, setJobs] = useState<MyJob[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = () => api<MyJob[]>("GET", "/v1/jobs/mine").then((list) => {
    setJobs(list);
    // Open the first job with offers waiting for an answer, so they can't be missed.
    setOpen((cur) => cur ?? list.find((j) => j.offersWaiting > 0)?.id ?? null);
  });
  useEffect(() => { load(); }, []);

  async function fund(id: string) {
    setShort(null);
    try {
      await api("POST", `/v1/jobs/${id}/fund`);
      toast("Funded. Your job is live");
      load();
    } catch (e) {
      const p = (e as ApiError).problem as any;
      if (p?.code === "insufficient_funds" && p.shortByKobo) { setShort({ jobId: id, kobo: p.shortByKobo }); setOpen(id); return; }
      toast(p?.title ?? "Couldn't fund");
    }
  }
  // Back from adding money for a job (/hire?fund=<id>): fund it now.
  useEffect(() => {
    const id = params.get("fund");
    if (!id) return;
    setParams({}, { replace: true });
    fund(id);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const waitingTotal = jobs?.reduce((t, j) => t + j.offersWaiting, 0) ?? 0;
  async function openToAll(j: MyJob) {
    try { await api("POST", `/v1/jobs/${j.id}/open`); toast("Listed for every worker nearby"); load(); }
    catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't list it"); }
  }
  async function cancel(j: MyJob) {
    const some = j.filled > 0;
    if (!window.confirm(some
      ? `Close the ${j.headcount - j.filled} open place${j.headcount - j.filled === 1 ? "" : "s"} on "${j.title}"? Money held for them goes back to your wallet. Your booked worker${j.filled === 1 ? "" : "s"} carry on.`
      : `Cancel "${j.title}"? Money held for it goes back to your wallet.`)) return;
    try {
      const r = await api<{ refundedKobo: number }>("POST", `/v1/jobs/${j.id}/cancel`);
      toast(`${some ? "Open places closed" : "Cancelled"}.${r.refundedKobo ? ` ${naira(r.refundedKobo)} is back in your wallet` : ""}`); load();
    } catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't cancel"); }
  }

  return (
    <section>
      <div className="page-head"><h1>My jobs</h1><Link className="btn primary" to="/hire/new">+ Post a job</Link></div>
      {waitingTotal > 0 && <p className="banner info">{waitingTotal} offer{waitingTotal === 1 ? " is" : "s are"} waiting for your answer. Offers lapse 24 hours after the worker's last move.</p>}
      <MarketPulse />
      {jobs?.length === 0 && <div className="empty"><h3>No jobs yet</h3><p className="muted">Post your first job in about a minute. No agency fees.</p></div>}
      <div className="list">
        {jobs?.map((j) => (
          <div key={j.id} className="card stack-sm">
            <div className="row-between">
              <div><h3>{j.title}</h3><p className="muted small">{j.categoryName}{j.custom ? " (custom request)" : ""} · {j.area} · {when(j.startsAt)}</p></div>
              <span className={`stamp ${j.status === "draft" ? "pending" : j.status === "live" ? "funded" : "approved"}`}>{j.status === "live" ? "Funded" : j.status}</span>
            </div>
            <p className="mono">{price(j.rateKobo, j.payType)} · {j.hoursPerDay} h × {j.days} d · {j.filled}/{j.headcount} hired</p>
            {["draft", "live", "filled"].includes(j.status) && <JobFiles jobId={j.id} remote={j.workMode === "remote"} />}
            {j.status === "draft" && <button className="btn accent" onClick={() => fund(j.id)}>Fund {naira(j.payment?.inAppKobo ?? j.cost.totalKobo)}</button>}
            {short?.jobId === j.id && (
              <div className="card stack-sm">
                <b>Your wallet is <span className="mono">{naira(short.kobo)}</span> short</b>
                <AddMoney amountKobo={short.kobo} returnTo={`/hire?fund=${j.id}`} />
              </div>
            )}
            {j.directHire && j.status !== "cancelled" && (() => {
              const n = j.directHire.workerName, st = j.invite?.status;
              if (j.filled > 0 || st === "accepted") return <p className="small"><span className="stamp vetted">Direct hire</span> {n} accepted.</p>;
              if (j.status === "draft") return <p className="small"><span className="stamp vetted">Direct hire</span> Fund it to send the request to {n}.</p>;
              if (st === "pending") return <p className="small"><span className="stamp vetted">Direct hire</span> {j.invite?.turn === "worker" ? `Sent only to ${endSentence(n)} Waiting for their answer.` : `${n} replied. Answer below.`}</p>;
              return (
                <div className="banner warn stack-sm">
                  <span className="small"><b>{n} {st === "declined" ? "declined" : "didn't answer in time"}.</b> {j.gigId ? "Gig bookings are refunded automatically within a minute." : "List it for every worker nearby, or cancel and get your money back."}</span>
                  {!j.gigId && <div className="row wrap"><button className="btn primary sm" onClick={() => openToAll(j)}>Open to all workers</button><button className="btn ghost sm" onClick={() => cancel(j)}>Cancel job</button></div>}
                </div>
              );
            })()}
            {j.closed?.reason && <p className="small muted">Closed: {j.closed.reason.toLowerCase()}.{j.status === "filled" ? " Places nobody took were refunded; booked workers carry on." : " Money held for it went back to your wallet."}</p>}
            {j.status === "draft" && <p className="small muted">Not live yet: workers can't see it until it's funded. Drafts are withdrawn if the start time passes.</p>}
            {j.status === "live" && j.offersTotal === 0 && !j.directHire && <p className="small muted">No offers yet. Verified workers nearby have been told about it. If nobody takes it, it closes 6 hours after the start and the money comes back.</p>}
            {j.offersTotal > 0 && (
              <button className={`btn ${j.offersWaiting > 0 ? "primary" : "secondary"} offers-toggle`} aria-expanded={open === j.id} onClick={() => setOpen(open === j.id ? null : j.id)}>
                <span>{open === j.id ? "Hide offers" : `Offers · ${j.offersTotal}`}</span>
                {j.offersWaiting > 0 && open !== j.id && <span className="count-badge">{j.offersWaiting} to answer</span>}
              </button>
            )}
            {open === j.id && <Offers job={j} onChange={load} />}
            {(j.status === "draft" || j.status === "live") && !(j.directHire && j.invite && ["declined", "expired"].includes(j.invite.status)) && (
              <button className="linklike small muted self-start" onClick={() => cancel(j)}>{j.filled > 0 ? `Close ${j.headcount - j.filled} open place${j.headcount - j.filled === 1 ? "" : "s"} · refund` : "Cancel job"}</button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

/** Offers on one job. The hirer can accept, counter or decline when it's their turn, and withdraw a counter of theirs. */
function Offers({ job, onChange }: { job: MyJob; onChange: () => void }) {
  const { toast } = useApp();
  const [offers, setOffers] = useState<Offer[] | null>(null);
  const [countering, setCountering] = useState<string | null>(null);
  const [counterText, setCounterText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [topUp, setTopUp] = useState<{ offer: Offer; shortByKobo: number } | null>(null);
  const load = () => api<Offer[]>("GET", `/v1/jobs/${job.id}/offers`).then(setOffers);
  useEffect(() => { load(); }, [job.id]);
  const fixed = job.payType === "fixed";
  const open = job.status === "live";

  async function respond(o: Offer, action: "accept" | "counter" | "decline", rateKobo?: number) {
    setBusy(o.id);
    try {
      await api("POST", `/v1/offers/${o.id}/respond`, action === "counter" ? { action, rateKobo } : { action });
      toast(action === "accept" ? `${o.workerName.split(" ")[0]} is booked. See Visits for the schedule` : action === "counter" ? "Counter sent. They have 24 hours to answer" : "Offer declined");
      setCountering(null); setCounterText(""); setTopUp(null);
      load(); onChange(); window.dispatchEvent(new Event("hp:offers"));
    } catch (e) {
      const p = (e as ApiError).problem as any;
      if (p?.code === "needs_topup" && p.shortByKobo) setTopUp({ offer: o, shortByKobo: p.shortByKobo });
      else toast(p?.title ?? "Couldn't respond");
      if (p?.code === "offer_expired" || p?.code === "offer_closed" || p?.code === "job_filled") { load(); onChange(); }
    } finally { setBusy(null); }
  }

  if (!offers) return <Loading as="lines" />;
  const order = (o: Offer) => (o.status === "pending" && o.yourTurn ? 0 : o.status === "pending" ? 1 : o.status === "accepted" ? 2 : 3);
  // The server sends best fit first; keep that order within each group.
  const list = [...offers].sort((a, b) => order(a) - order(b));
  const counterKobo = koboOf(counterText);

  return (
    <div className="offers">
      {list.map((o) => {
        const pending = o.status === "pending";
        const blockedVplus = !!job.verifiedPlusOnly && o.kycLevel < 3;
        const first = o.workerName.split(" ")[0];
        return (
          <div key={o.id} className={`offer-row ${pending && o.yourTurn ? "your-turn" : ""}`}>
            <Avatar name={o.workerName} url={o.avatarUrl} />
            <div className="grow">
              <div className="strong">{o.handle ? <Link to={`/p/${o.handle}`}>{o.workerName}</Link> : o.workerName} <LevelStamp level={o.kycLevel} /> {o.vettedUntil && new Date(o.vettedUntil) > new Date() && <span className="stamp vetted" title="Passed Hourpay's skills assessment for this trade">Vetted</span>}</div>
              <div className="muted small"><TrustChip t={o.trust} /> <Stars rating={o.rating} reviews={o.reviews} /> · {o.jobsDone} job{o.jobsDone === 1 ? "" : "s"} done</div>
              {o.fit && <div className="fit small" title="How well this worker fits your job: trust, vetting, reviews and history with you. Price isn't part of it."><span className="score">Fit {o.fit.score}</span>{o.fit.reasons.map((r) => <span key={r} className="chip">{r}</span>)}</div>}
              {pending && <div className="small"><Countdown to={o.expiresAt} label={o.yourTurn ? "Answer within" : "They have"} /></div>}
            </div>
            <div className="right">
              <div className="mono strong">{price(o.rateKobo, job.payType)}</div>
              {o.deltaKobo !== 0 && <div className={`small mono ${o.deltaKobo > 0 ? "warn-text" : "ok-text"}`}>{o.deltaKobo > 0 ? "+" : "−"}{naira(Math.abs(o.deltaKobo))} vs your rate</div>}
            </div>

            <div className="full stack-sm">
              <div className="row wrap">
                {!pending && <span className={`stamp ${o.status === "accepted" ? "approved" : "pending"}`}>{o.status === "accepted" ? "Booked" : o.status === "declined" ? "Declined" : "Expired"}</span>}
                <MessageButton jobId={job.id} workerId={o.workerId} name={first} className="btn ghost sm" compact />
              </div>

              {pending && open && blockedVplus && (
                <>
                  <p className="small muted">Not Verified+ yet, so {first} can't be booked for a home, family or driving job.</p>
                  <div className="row"><button className="btn ghost sm" disabled={busy === o.id} onClick={() => respond(o, "decline")}>Decline</button></div>
                </>
              )}

              {pending && open && !blockedVplus && o.yourTurn && countering !== o.id && (
                <>
                  <p className="small">{o.round === 0 ? (o.deltaKobo === 0 ? `${first} accepts your rate.` : `${first} asks for ${price(o.rateKobo, job.payType)}.`) : `${first} countered with ${price(o.rateKobo, job.payType)}.`}</p>
                  <div className="offer-actions">
                    <button className="btn primary" disabled={busy === o.id} onClick={() => respond(o, "accept")}>{busy === o.id ? "…" : `Accept ${price(o.rateKobo, job.payType)}`}</button>
                    {o.countersLeft > 0 && <button className="btn secondary" disabled={busy === o.id} onClick={() => { setCountering(o.id); setCounterText(String(job.rateKobo / 100)); }}>Counter</button>}
                    <button className="btn ghost" disabled={busy === o.id} onClick={() => window.confirm(`Decline ${first}'s offer?`) && respond(o, "decline")}>Decline</button>
                  </div>
                  {o.countersLeft <= 0 && <p className="small muted">No counters left: accept or decline.</p>}
                </>
              )}

              {pending && open && !blockedVplus && o.yourTurn && countering === o.id && (
                <form className="stack-sm" onSubmit={(e) => { e.preventDefault(); if (counterKobo > 0) respond(o, "counter", counterKobo); }}>
                  <label className="field"><span>Your counter {fixed ? "(price for the whole job)" : "(per hour)"}</span>
                    <div className="money-input"><span>{symbolOf()}</span><input className="input mono" inputMode="decimal" autoFocus value={counterText}
                      onChange={(e) => setCounterText(amountText(e.target.value))} aria-label={`Counter amount in ${currencyWord()}`} /></div>
                  </label>
                  <p className="small muted">{first} asked {price(o.rateKobo, job.payType)}; you posted {price(job.rateKobo, job.payType)}. {o.countersLeft - 1 > 0 ? `${o.countersLeft - 1} more counter${o.countersLeft - 1 === 1 ? "" : "s"} after this.` : "This is the last counter."}</p>
                  <div className="offer-actions">
                    <button className="btn primary" disabled={busy === o.id || counterKobo <= 0 || counterKobo === o.rateKobo}>Send counter {counterKobo > 0 ? price(counterKobo, job.payType) : ""}</button>
                    <button type="button" className="btn ghost" onClick={() => setCountering(null)}>Cancel</button>
                  </div>
                </form>
              )}

              {pending && open && !blockedVplus && !o.yourTurn && (
                <div className="row-between wrap">
                  <span className="small muted">{job.directHire && o.round === 0 ? `You sent this job to ${first} at ${price(o.rateKobo, job.payType)}.` : `You countered with ${price(o.rateKobo, job.payType)}.`} Waiting for {first} to answer.</span>
                  <button className="btn ghost sm" disabled={busy === o.id} onClick={() => window.confirm(job.directHire && o.round === 0 ? `Withdraw your request to ${first}?` : `Withdraw your counter and decline ${first}?`) && respond(o, "decline")}>Withdraw</button>
                </div>
              )}

              {pending && !open && <span className="small muted">This job is {job.status}, so this offer can't be accepted.</span>}

              {topUp?.offer.id === o.id && (
                <div className="card stack-sm">
                  <b>Add {naira(topUp.shortByKobo)} to accept this rate</b>
                  <AddMoney amountKobo={topUp.shortByKobo} returnTo="/hire" />
                  <span className="small muted">Then come back to this offer and tap Accept.</span>
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function groupBy(cats: Category[]) {
  return cats.reduce<Record<string, Category[]>>((acc, c) => ((acc[c.group] ??= []).push(c), acc), {});
}
function tomorrow9() {
  const d = new Date(Date.now() + 86_400_000);
  d.setHours(9, 0, 0, 0);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:00`;
}

interface NearbyWorker { trust?: TrustChipData | null; id: string; name: string; avatarUrl?: string | null; category: string; categoryName: string; rateKobo: number; kycLevel: number; vetted: boolean; handle: string | null; shiftsDone: number; jobsDone: number; rating: number | null; reviews: number; city: string; state: string; distanceM?: number }

type WorkerChip = "near" | "vplus" | "rated" | "trusted" | "rehired" | "experienced";
const WORKER_CHIP: Record<WorkerChip, string> = { near: "Within 5 km", vplus: "Verified+", rated: "★ 4.5+", trusted: "Trust 70+", rehired: "Rehired", experienced: "5+ jobs done" };

/** Hirer: verified workers near you (or in your chosen states/cities), by trade. */
/** Hire → Nearby: workers around you, or ready-made gigs to book. The choice is kept in the link (?view=gigs). */
export function HireNearby() {
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "gigs" ? "gigs" : "workers";
  const pick = (v: "workers" | "gigs") => { const n = new URLSearchParams(v === "gigs" ? params : undefined); v === "gigs" ? n.set("view", "gigs") : n.delete("view"); setParams(n, { replace: true }); };
  return (
    <>
      <div className="seg block nearby-switch" role="tablist" aria-label="Find people">
        <button role="tab" aria-pressed={view === "workers"} aria-selected={view === "workers"} onClick={() => pick("workers")}>Workers</button>
        <button role="tab" aria-pressed={view === "gigs"} aria-selected={view === "gigs"} onClick={() => pick("gigs")}>Gigs</button>
      </div>
      {view === "gigs" ? <GigsBrowse /> : <NearbyWorkers />}
    </>
  );
}

export function NearbyWorkers() {
  const [cats, setCats] = useState<Category[]>([]);
  const [category, setCategory] = useState("");
  const [vettedOnly, setVettedOnly] = useState(false);
  const [on, setOn] = useState<Set<WorkerChip>>(new Set());
  const toggle = (c: WorkerChip) => setOn((s) => { const n = new Set(s); n.has(c) ? n.delete(c) : n.add(c); return n; });
  useEffect(() => { api<Category[]>("GET", "/v1/categories").then(setCats); }, []);
  const extra = [category && `category=${category}`, vettedOnly && "vettedOnly=true"].filter(Boolean).join("&");
  const { data, problem, bar, needed, prefs, view } = useLocationSearch<{ workers: NearbyWorker[] }>("/v1/workers/nearby", extra);
  const all = data?.workers;
  // Vetted is filtered on the server (it changes the order); the rest filter what's already loaded.
  const workers = all?.filter((w) =>
    (!on.has("vplus") || w.kycLevel >= 3) &&
    (!on.has("rated") || (w.rating ?? 0) >= 4.5) &&
    (!on.has("trusted") || (w.trust?.score ?? 0) >= 70) &&
    (!on.has("rehired") || (w.trust?.rehired ?? 0) > 0) &&
    (!on.has("experienced") || w.jobsDone >= 5) &&
    (!on.has("near") || (w.distanceM !== undefined && w.distanceM <= 5_000)));
  const chips: WorkerChip[] = [...(prefs?.mode === "areas" || !view.local ? [] : (["near"] as WorkerChip[])), "vplus", "rated", "trusted", "rehired", "experienced"];
  const km = (m?: number) => (m === undefined ? "" : m < 1000 ? "under 1 km" : `~${(m / 1000).toFixed(m < 10_000 ? 1 : 0)} km`);
  return (
    <section>
      <div className="page-head"><h1>Workers {!view.local ? `in ${view.name}` : prefs?.mode === "areas" ? "in your areas" : "near you"}</h1>{bar}</div>
      <CountryNote what="workers" />
      <SkillPicker options={catOptions(cats)} value={category} onChange={setCategory} allLabel="All trades" />
      <div className="filter-chips" role="group" aria-label="Filter workers">
        <button className="fchip" aria-pressed={vettedOnly} onClick={() => setVettedOnly((v) => !v)}>Vetted only</button>
        {chips.map((c) => <button key={c} className="fchip" aria-pressed={on.has(c)} onClick={() => toggle(c)}>{WORKER_CHIP[c]}</button>)}
        {(on.size > 0 || vettedOnly) && all && <button className="linklike small" onClick={() => { setOn(new Set()); setVettedOnly(false); }}>Clear · {workers!.length} of {all.length}</button>}
      </div>
      {needed}
      {problem && !needed && <p className="err">{problem.title}</p>}
      {!workers && !problem && <Loading as="cards" n={2} />}
      {!!all?.length && workers?.length === 0 && <div className="empty"><h3>No workers match these filters</h3><p className="muted">Turn a filter off to see more.</p></div>}
      {all?.length === 0 && (
        <div className="empty">
          <h3>No verified workers {!view.local ? `in ${view.name}` : prefs?.mode === "areas" ? "in these areas" : "this close"} yet</h3>
          {view.local && <p className="muted">Post the job anyway: we notify workers as they come online. {prefs?.mode === "areas" ? "Or add more areas." : "Or try a bigger distance."}</p>}
        </div>
      )}
      <div className="list">
        {workers?.map((w) => (
          <div key={w.id} className="card worker-card">
            <Avatar name={w.name} url={w.avatarUrl} />
            <div className="grow">
              <div className="strong">{w.handle ? <Link to={`/p/${w.handle}`}>{w.name}</Link> : w.name} <LevelStamp level={w.kycLevel} /> {w.vetted && <span className="stamp vetted" title="Passed Hourpay's skills assessment">Vetted</span>}</div>
              <div className="muted small">{w.categoryName} · <TrustChip t={w.trust} /> <Stars rating={w.rating} reviews={w.reviews} /> · {w.jobsDone} job{w.jobsDone === 1 ? "" : "s"} done</div>
              <div className="small">📍 {w.city}, {w.state}{w.distanceM !== undefined && <> · <span className="mono">{km(w.distanceM)}</span></>}</div>
            </div>
            <div className="right">
              <div className="mono strong">{moneyIn(view.code)(w.rateKobo, { perHour: true })}</div>
              <Link className="btn primary sm" to={`/hire/new?worker=${w.id.split(":")[0]}&category=${w.category}&rate=${w.rateKobo}`}>Hire</Link>
            </div>
          </div>
        ))}
      </div>
      <p className="fine">Exact addresses are never shown. Distances are rounded, and workers see your address only after you confirm them.</p>
    </section>
  );
}
