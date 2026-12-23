import { useCallback, useEffect, useRef, useState } from "react";
import { platformAuthenticatorIsAvailable, startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { api, ApiError, setPinHandler, type PinAsk, type PinProof } from "./api";

/** Mirrors the server's rule (pin.ts pinProblem) so people hear about a weak PIN before they submit. */
export function pinProblem(pin: string): string | null {
  if (!/^\d{4,6}$/.test(pin)) return "Your PIN must be 4 to 6 digits";
  if (/^(\d)\1+$/.test(pin)) return "Don't use the same digit for every number";
  const d = [...pin].map(Number);
  const step = d[1] - d[0];
  if ((step === 1 || step === -1) && d.every((x, i) => i === 0 || x - d[i - 1] === step)) return "Don't use a run of numbers like 1234";
  return null;
}
const errOf = (e: unknown, d: string) => (e as ApiError).problem?.title ?? d;

/* ───────────── Fingerprint / face unlock (WebAuthn platform authenticator) ───────────── */

/** True when this phone/computer has a built-in fingerprint, face or screen-lock check the browser can use. */
export function useBiometricSupport() {
  const [ok, setOk] = useState(false);
  useEffect(() => { platformAuthenticatorIsAvailable().then(setOk).catch(() => setOk(false)); }, []);
  return ok;
}

/** Scan, and swap the signed answer for a one-time token the money request sends instead of the PIN. */
async function biometricUnlock(): Promise<string> {
  const optionsJSON = await api("POST", "/v1/me/biometrics/unlock/options");
  const response = await startAuthentication({ optionsJSON });
  return (await api<{ token: string }>("POST", "/v1/me/biometrics/unlock", { response })).token;
}

/** "Chrome on Android", "Safari on iPhone"… so people can tell their devices apart in Settings. */
function deviceLabel() {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : "this device";
  const br = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return `${br} on ${os}`;
}

/** WebAuthn errors people can do something about, in plain words. Cancelling the system prompt is not an error. */
function bioError(e: unknown): string | null {
  const name = (e as Error)?.name;
  if (name === "NotAllowedError" || name === "AbortError") return null;
  if (name === "InvalidStateError") return "Fingerprint unlock is already on for this device";
  if (e instanceof ApiError) return e.problem.title;
  return "Fingerprint check didn't work. Use your PIN";
}

function FingerprintIcon({ size = 26 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <path d="M6.5 5.5A8 8 0 0 1 20 11.5v1" /><path d="M4 9.5a8 8 0 0 1 1-2.5" /><path d="M4 13v-1.5" />
      <path d="M8 18.5a12 12 0 0 0 1-6.5 3 3 0 0 1 6 0c0 2 0 4-.5 6" /><path d="M12 12v1.5c0 2.5-.5 4.8-1.5 7" />
      <path d="M18.5 16.5c-.2 1.3-.5 2.6-1 3.8" /><path d="M6.8 15.5c-.2 1.2-.6 2.3-1.1 3.3" /><path d="M9 6.8A5 5 0 0 1 17 11v1.5" />
    </svg>
  );
}

/* ───────────── Keypad ───────────── */

/**
 * On-screen number pad with dots, like a bank app. Physical keyboards work too (digits, Backspace, Enter).
 * autoSubmit: submit as soon as `max` digits are in (fixed-length codes). Otherwise a Confirm key.
 */
export function PinPad({ value, onChange, onSubmit, min = 4, max = 6, autoSubmit, extraKey, label, error, busy, submitLabel = "Confirm" }: {
  value: string; onChange: (v: string) => void; onSubmit: (v: string) => void; min?: number; max?: number; autoSubmit?: boolean;
  extraKey?: React.ReactNode; label: string; error?: string; busy?: boolean; submitLabel?: string;
}) {
  const latest = useRef({ value, onChange, onSubmit, busy });
  latest.current = { value, onChange, onSubmit, busy };
  const press = useCallback((k: string) => {
    const { value: v, onChange: set, onSubmit: submit, busy: b } = latest.current;
    if (b) return;
    navigator.vibrate?.(8);
    if (k === "back") return set(v.slice(0, -1));
    if (k === "ok") { if (v.length >= min) submit(v); return; }
    if (v.length >= max) return;
    const next = v + k;
    set(next);
    if (autoSubmit && next.length === max) submit(next);
  }, [min, max, autoSubmit]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") press("back");
      else if (e.key === "Enter") press("ok");
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [press]);

  const slots = autoSubmit ? max : Math.min(max, Math.max(min, value.length + (value.length < max ? 1 : 0)));
  return (
    <div className="pinpad">
      <p className="pinpad-label">{label}</p>
      <div className={`pin-dots ${error ? "shake" : ""}`} role="status" aria-live="polite" aria-label={`${value.length} digit${value.length === 1 ? "" : "s"} entered`}>
        {Array.from({ length: slots }, (_, i) => <span key={i} className={i < value.length ? "on" : ""} />)}
      </div>
      <p className="hint err" role="alert">{error}</p>
      <div className="keys" role="group" aria-label="Number pad">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => <button key={d} type="button" className="key" onClick={() => press(d)} disabled={busy}>{d}</button>)}
        {extraKey ?? <span />}
        <button type="button" className="key" onClick={() => press("0")} disabled={busy}>0</button>
        <button type="button" className="key fn" onClick={() => press("back")} disabled={busy || !value} aria-label="Delete last digit">
          <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 5H9l-6 7 6 7h12z" /><path d="m17 9-6 6M11 9l6 6" /></svg>
        </button>
      </div>
      {!autoSubmit && <button type="button" className="btn primary" disabled={busy || value.length < min} onClick={() => press("ok")}>{busy ? "Please wait…" : submitLabel}</button>}
    </div>
  );
}

/* ───────────── PIN flows ───────────── */

type Mode = "enter" | "setup" | "change" | "reset";
type Step = "current" | "code" | "new" | "confirm";
const TITLES: Record<Mode, string> = { enter: "Confirm it's you", setup: "Set your transaction PIN", change: "Change your PIN", reset: "Reset your PIN" };
const STEP_LABEL: Record<Step, string> = { current: "Enter your current PIN", code: "Enter the 6-digit code we sent you", new: "Choose a new 4–6 digit PIN", confirm: "Enter the new PIN again" };
const FIRST: Record<Mode, Step> = { enter: "new", setup: "new", change: "current", reset: "code" };

/**
 * Every PIN job, one keypad screen at a time. "enter" only collects the PIN (or a fingerprint token) and hands it back;
 * the caller retries its request with it. The others save the PIN on the server first.
 */
export function PinForm({ mode: start, message, biometric, onDone, onCancel }: {
  mode: Mode; message?: string; biometric?: boolean; onDone: (proof: PinProof) => void; onCancel?: () => void;
}) {
  const [mode, setMode] = useState<Mode>(start);
  const [step, setStep] = useState<Step>(FIRST[start]);
  const [entry, setEntry] = useState("");
  const [saved, setSaved] = useState({ current: "", code: "", pin: "" });
  const [err, setErr] = useState(message && start === "enter" ? message : "");
  const [busy, setBusy] = useState(false);
  const [codeSent, setCodeSent] = useState<{ devCode?: string; channel: "sms" | "whatsapp" } | null>(null);
  const [waCodes, setWaCodes] = useState(false);
  useEffect(() => {
    if (mode === "reset") api<{ whatsappCodes?: boolean }>("GET", "/v1/support/public-contact").then((c) => setWaCodes(!!c.whatsappCodes)).catch(() => {});
  }, [mode]);
  const bioReady = useBiometricSupport() && Boolean(biometric) && mode === "enter";
  const triedBio = useRef(false);

  const fail = (m: string, back?: Step) => { setErr(m); setEntry(""); if (back) setStep(back); };
  const go = (s: Step) => { setStep(s); setEntry(""); setErr(""); };

  async function useBio() {
    setBusy(true); setErr("");
    try { onDone({ token: await biometricUnlock() }); }
    catch (e) { const m = bioError(e); if (m) setErr(m); }
    finally { setBusy(false); }
  }
  // Offer the fingerprint straight away when this device has it; the keypad stays there as the fallback.
  useEffect(() => {
    if (bioReady && !triedBio.current && !message) { triedBio.current = true; useBio(); }
  }, [bioReady]); // eslint-disable-line react-hooks/exhaustive-deps

  async function sendCode(channel: "sms" | "whatsapp") {
    setBusy(true);
    try { setCodeSent(await api("POST", "/v1/me/pin/reset", { channel })); setErr(""); }
    catch (e) { setErr(errOf(e, "Couldn't send the code")); }
    finally { setBusy(false); }
  }

  async function submit(v: string) {
    setErr("");
    if (mode === "enter") return onDone({ pin: v });
    if (step === "current") { setSaved({ ...saved, current: v }); return go("new"); }
    if (step === "code") { setSaved({ ...saved, code: v }); return go("new"); }
    if (step === "new") {
      const problem = pinProblem(v);
      if (problem) return fail(problem);
      setSaved({ ...saved, pin: v });
      return go("confirm");
    }
    if (v !== saved.pin) return fail("The two PINs don't match. Choose your new PIN again", "new");
    setBusy(true);
    try {
      await api("PUT", "/v1/me/pin", { pin: v, ...(mode === "change" ? { currentPin: saved.current } : {}), ...(mode === "reset" ? { resetCode: saved.code } : {}) });
      onDone({ pin: v });
    } catch (e) {
      const p = (e as ApiError).problem;
      // Wrong current PIN or code: start again from that step, with the server's message (it counts the tries).
      fail(errOf(e, "Couldn't save your PIN"), p?.code === "pin_invalid" ? "current" : p?.code?.startsWith("otp_") ? "code" : "new");
    } finally { setBusy(false); }
  }

  const forgot = () => { setMode("reset"); setStep("code"); setEntry(""); setErr(""); setCodeSent(null); };
  return (
    <div className="stack pin-form">
      <h2 id="pin-title">{TITLES[mode]}</h2>
      {mode === "setup" && step === "new" && <p className="why">{message ?? "You'll enter it for every withdrawal and every payment you release."} Avoid your birthday or phone number.</p>}
      {mode === "reset" && !codeSent ? <>
        <p className="why">We'll send a code to the phone number on your account.</p>
        {err && <p className="hint err" role="alert">{err}</p>}
        <button type="button" className="btn primary" disabled={busy} onClick={() => sendCode("sms")}>{busy ? "Sending…" : "Text me a code"}</button>
        {waCodes && <button type="button" className="btn whatsapp" disabled={busy} onClick={() => sendCode("whatsapp")}>Get the code on WhatsApp</button>}
      </> : <>
        <PinPad
          key={`${mode}-${step}`}
          label={mode === "enter" ? (bioReady ? "Use your fingerprint or enter your PIN" : "Enter your transaction PIN") : STEP_LABEL[step]}
          value={entry} onChange={(v) => { setEntry(v); if (err) setErr(""); }} onSubmit={submit}
          min={step === "code" ? 6 : 4} max={6} autoSubmit={step === "code"} error={err} busy={busy}
          submitLabel={step === "new" ? "Next" : mode === "enter" ? "Confirm" : "Save PIN"}
          extraKey={bioReady ? <button type="button" className="key fn bio" onClick={useBio} disabled={busy} aria-label="Use fingerprint or face"><FingerprintIcon /></button> : undefined}
        />
        {step === "code" && codeSent && <p className="small muted center-text">Sent {codeSent.channel === "whatsapp" ? "on WhatsApp. If it can't be delivered, we'll text you a new code." : "by SMS."}{" "}
          <button type="button" className="link-btn" onClick={() => { setCodeSent(null); setEntry(""); setErr(""); }}>Didn't get it?</button></p>}
        {step === "code" && codeSent?.devCode && <p className="small muted mono center-text">Dev code: {codeSent.devCode}</p>}
      </>}
      <div className="row-between">
        {(mode === "enter" || mode === "change") ? <button type="button" className="btn ghost sm" onClick={forgot}>Forgot PIN?</button> : <span />}
        {onCancel && <button type="button" className="btn ghost sm" onClick={onCancel}>Cancel</button>}
      </div>
    </div>
  );
}

/** Mounted once at the app root. Any money request the server answers with "PIN needed" opens this sheet, then retries. */
export function PinHost() {
  const [req, setReq] = useState<(PinAsk & { resolve: (p: PinProof | null) => void; n: number }) | null>(null);
  useEffect(() => {
    let n = 0;
    setPinHandler((ask) => new Promise((resolve) => setReq({ ...ask, resolve, n: ++n })));
    return () => { setPinHandler(null); };
  }, []);
  if (!req) return null;
  const close = (p: PinProof | null) => { req.resolve(p); setReq(null); };
  return (
    <div className="scrim" role="dialog" aria-modal="true" aria-labelledby="pin-title">
      <div className="sheet">
        <div className="handle" />
        {/* key: a wrong PIN remounts the form empty, with the server's "N tries left" message */}
        <PinForm key={req.n} mode={req.mode} message={req.message} biometric={req.biometric} onDone={close} onCancel={() => close(null)} />
      </div>
    </div>
  );
}

/* ───────────── My Profile → Settings → Security ───────────── */

interface Bio { id: string; label: string; createdAt: string; lastUsedAt: string | null; thisDevice: boolean }

export function PinSettings({ toast }: { toast: (m: string) => void }) {
  const [s, setS] = useState<{ set: boolean; setAt: string | null; lockedUntil: string | null } | null>(null);
  const [bios, setBios] = useState<Bio[]>([]);
  const [mode, setMode] = useState<Mode | null>(null);
  const [busy, setBusy] = useState(false);
  const supported = useBiometricSupport();
  const load = () => {
    api("GET", "/v1/me/pin").then(setS).catch(() => {});
    api<Bio[]>("GET", "/v1/me/biometrics").then(setBios).catch(() => {});
  };
  useEffect(() => { load(); }, []);
  if (!s) return null;
  const here = bios.find((b) => b.thisDevice);
  const fmt = (d: string) => new Date(d).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric" });

  async function enableBio() {
    setBusy(true);
    try {
      // The server asks for the PIN first (the PIN sheet opens by itself), then the phone asks for the fingerprint/face.
      const optionsJSON = await api("POST", "/v1/me/biometrics/register/options");
      const response = await startRegistration({ optionsJSON });
      await api("POST", "/v1/me/biometrics/register", { response, label: deviceLabel() });
      toast("Fingerprint unlock is on for this device");
      load();
    } catch (e) {
      const m = (e as ApiError).problem?.code === "pin_cancelled" ? null : bioError(e);
      if (m) toast(m);
    } finally { setBusy(false); }
  }
  async function removeBio(b: Bio) {
    try { await api("DELETE", `/v1/me/biometrics/${encodeURIComponent(b.id)}`); toast(`Fingerprint unlock turned off for ${b.label}`); load(); }
    catch (e) { toast(errOf(e, "Couldn't turn it off")); }
  }

  return (
    <div className="card stack" id="security">
      <h2>Security</h2>
      {mode ? (
        <PinForm mode={mode} onDone={() => { toast(mode === "setup" ? "PIN set" : mode === "change" ? "PIN changed" : "PIN reset"); setMode(null); load(); }} onCancel={() => setMode(null)} />
      ) : <>
        <div className="row-between">
          <div><b>Transaction PIN</b><div className="small muted">{s.set ? `Set${s.setAt ? ` ${fmt(s.setAt)}` : ""}. Needed for every withdrawal and payment you release.` : "Not set yet. You'll need one before you withdraw or release a payment."}</div></div>
          <button className="btn secondary sm" onClick={() => setMode(s.set ? "change" : "setup")}>{s.set ? "Change" : "Set PIN"}</button>
        </div>
        {s.lockedUntil && <p className="banner warn small">Too many wrong PINs. Withdrawals and releases are paused until {new Date(s.lockedUntil).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })}.</p>}

        <div className="row-between">
          <div><b>Fingerprint or face unlock</b><div className="small muted">
            {here ? `On for this device since ${fmt(here.createdAt)}. Use it instead of typing your PIN.`
              : !supported ? "This device or browser has no fingerprint or face unlock we can use. Your PIN still works."
              : !s.set ? "Set a PIN first. Then you can use your fingerprint or face instead of typing it."
              : "Pay and withdraw with your fingerprint or face instead of typing your PIN."}
          </div></div>
          {here ? <button className="btn ghost sm" onClick={() => removeBio(here)}>Turn off</button>
            : <button className="btn secondary sm" disabled={!supported || !s.set || busy} onClick={enableBio}>{busy ? "Waiting…" : "Turn on"}</button>}
        </div>
        {bios.filter((b) => !b.thisDevice).length > 0 && (
          <ul className="ledger">
            {bios.filter((b) => !b.thisDevice).map((b) => (
              <li key={b.id}><div><b>{b.label}</b><span className="small muted">Added {fmt(b.createdAt)}{b.lastUsedAt ? ` · last used ${fmt(b.lastUsedAt)}` : ""}</span></div>
                <button className="btn ghost sm" onClick={() => removeBio(b)}>Remove</button></li>
            ))}
          </ul>
        )}
        <p className="small muted">You sign in with a code we text to your phone, so there's no password to steal. Your fingerprint never leaves your phone; Hourpay only sees that the check passed. Never share your PIN or SMS codes. Hourpay staff will never ask for them.</p>
      </>}
    </div>
  );
}
