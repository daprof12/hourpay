import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, ApiError, saveTokens } from "../api";
import { useApp } from "../App";
import { Logo } from "../Logo";
import { useCountries } from "../Country";

type Channel = "sms" | "whatsapp";

export function Login() {
  const { reload } = useApp();
  const nav = useNavigate();
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  // The country picked last time on this device, else where the visitor seems to be. They can change it.
  const list = useCountries();
  const [picked, setPicked] = useState(() => localStorage.getItem("hp.country") ?? "");
  const country = picked || list?.detected || "NG";
  const row = list?.countries.find((c) => c.code === country);
  const dial = row?.dial ?? (country === "NG" ? "+234" : "");
  const [step, setStep] = useState<"phone" | "code">("phone");
  const [devCode, setDevCode] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [suspended, setSuspended] = useState(() => sessionStorage.getItem("hp.suspended") === "1");
  const [sentBy, setSentBy] = useState<{ asked: Channel; got: Channel }>({ asked: "sms", got: "sms" });
  const [wait, setWait] = useState(0); // seconds until another code can be sent
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  const [support, setSupport] = useState<{ whatsappUrl: string; supportNumber: string; whatsappCodes?: boolean } | null>(null);
  useEffect(() => { api("GET", "/v1/support/public-contact").then(setSupport).catch(() => {}); }, []);

  async function requestCode(channel: Channel) {
    setErr("");
    setBusy(true);
    try {
      const r = await api<{ devCode?: string; channel: Channel }>("POST", "/v1/auth/otp/request", { phone, country, channel });
      setDevCode(r.devCode ?? null);
      setSentBy({ asked: channel, got: r.channel });
      setCode("");
      setWait(60);
      setStep("code");
    } catch (e) {
      setErr((e as ApiError).problem?.title ?? "Couldn't send the code");
    } finally {
      setBusy(false);
    }
  }
  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      const r = await api<{ accessToken: string; refreshToken: string }>("POST", "/v1/auth/otp/verify", { phone, country, code });
      localStorage.setItem("hp.country", country);
      saveTokens(r);
      sessionStorage.removeItem("hp.suspended");
      setSuspended(false);
      await reload();
      const who = await api<{ role?: string }>("GET", "/v1/me").catch(() => null);
      nav(who?.role === "admin" ? "/admin" : localStorage.getItem("hp.mode") === "hire" ? "/hire" : "/jobs");
    } catch (e) {
      if ((e as ApiError).problem?.code === "account_suspended") setSuspended(true);
      else setErr((e as ApiError).problem?.title ?? "Couldn't verify the code");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <div className="auth-card">
        <Link to="/welcome" className="logo lg logo-link" aria-label="Hourpay home page"><Logo height={44} /></Link>
        <p className="overline">Set your rate · Get paid by the hour</p>
        <h1>{step === "phone" ? "Welcome" : "Enter your code"}</h1>
        {suspended && (
          <div className="banner danger stack" role="alert">
            <b>This account is suspended</b>
            <span>If you think this is a mistake, message Hourpay support on WhatsApp and we'll review it.</span>
            {support && <a className="btn whatsapp sm" href={support.whatsappUrl} target="_blank" rel="noopener noreferrer">WhatsApp {fmtPhone(support.supportNumber)}</a>}
          </div>
        )}
        {step === "phone" ? (
          <form className="stack" onSubmit={(e) => {
            e.preventDefault();
            const by = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
            requestCode(by?.value === "whatsapp" ? "whatsapp" : "sms");
          }}>
            <label className="field">
              <span>Country</span>
              <select className="input" value={country} onChange={(e) => setPicked(e.target.value)} autoComplete="country">
                {!row && <option value={country}>{country === "NG" ? "Nigeria" : country}</option>}
                {list?.countries.map((c) => <option key={c.code} value={c.code}>{c.name} ({c.dial})</option>)}
              </select>
              {row && !row.workOpen && <small className="muted">Hourpay isn't open for paid work in {row.name} yet. You can sign up and look around.</small>}
            </label>
            <label className="field">
              <span>Phone number</span>
              <div className="input prefix"><span className="pre mono">{dial}</span>
                <input inputMode="tel" autoComplete="tel-national" placeholder={country === "NG" ? "803 123 4567" : "Your mobile number"} value={phone} onChange={(e) => setPhone(e.target.value)} required aria-describedby="phone-help" />
              </div>
              <small id="phone-help" className="muted">We'll send a 6-digit code{support?.whatsappCodes ? "" : " by SMS"}.</small>
            </label>
            {err && <p className="err" role="alert">{err}</p>}
            <button className="btn primary block lg" value="sms" disabled={busy}>{busy ? "Sending…" : support?.whatsappCodes ? "Text me a code" : "Continue"}</button>
            {support?.whatsappCodes && <button className="btn whatsapp block lg" value="whatsapp" disabled={busy}>Get the code on WhatsApp</button>}
            <p className="small muted center-text">By continuing you agree to Hourpay's <Link to="/terms">Terms</Link> and <Link to="/privacy">Privacy Policy</Link>.</p>
          </form>
        ) : (
          <form onSubmit={verify} className="stack">
            <label className="field">
              <span>6-digit code sent {sentBy.got === "whatsapp" ? "on WhatsApp" : "by SMS"} to {/^\+/.test(phone) ? phone : `${dial} ${phone.replace(/^0/, "")}`}</span>
              <input className="input mono otp" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required autoFocus />
            </label>
            {sentBy.asked !== sentBy.got && <p className="banner info">{sentBy.asked === "whatsapp" ? "WhatsApp isn't available right now, so we texted your code instead." : "SMS isn't available right now, so we sent your code on WhatsApp."}</p>}
            {sentBy.got === "whatsapp" && <p className="small muted">If WhatsApp can't deliver it, we'll text you a new code.</p>}
            {devCode && <p className="banner info">Development build: your code is <b className="mono">{devCode}</b></p>}
            {err && <p className="err" role="alert">{err}</p>}
            <button className="btn primary block lg" disabled={busy || code.length !== 6}>{busy ? "Checking…" : "Verify"}</button>
            {wait > 0
              ? <p className="small muted center-text">You can ask for another code in {wait} s</p>
              : <div className="stack">
                  <button type="button" className="btn block" disabled={busy} onClick={() => requestCode("sms")}>Text me a new code</button>
                  {support?.whatsappCodes && <button type="button" className="btn block" disabled={busy} onClick={() => requestCode("whatsapp")}>Send a new code on WhatsApp</button>}
                </div>}
            <button type="button" className="btn ghost block" onClick={() => { setErr(""); setStep("phone"); }}>Change number</button>
          </form>
        )}
        <p className="fine">Hourpay will never ask for your OTP, PIN or card details. In danger? Call <a href="tel:112">112</a>.
          {support && <> Need help? <a href={support.whatsappUrl} target="_blank" rel="noopener noreferrer">Talk to Support</a></>}</p>
      </div>
    </div>
  );
}

/** "+2348133774698" → "0813 377 4698": how Nigerians write numbers. */
export function fmtPhone(e164: string) {
  const d = e164.replace(/\D/g, "");
  const local = d.startsWith("234") ? "0" + d.slice(3) : d;
  return local.length === 11 ? `${local.slice(0, 4)} ${local.slice(4, 7)} ${local.slice(7)}` : e164;
}
