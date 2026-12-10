import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, ApiError, runFaceCheck } from "../api";
import { useApp } from "../App";

/** Phone (done) → NIN → active liveness = Level 1. */
export function Onboarding() {
  const { me, reload } = useApp();
  const nav = useNavigate();
  const [fullName, setFullName] = useState(me?.name ?? "");
  const [nin, setNin] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const step = me?.ninVerified ? 2 : 1;

  async function submitNin(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      await api("POST", "/v1/kyc/nin", { nin, fullName });
      await reload();
    } catch (e) {
      setErr((e as ApiError).problem?.title ?? "Couldn't verify NIN");
    } finally {
      setBusy(false);
    }
  }

  async function face() {
    setErr("");
    setBusy(true);
    try {
      const ok = await runFaceCheck("onboarding", "We confirm you are the person on this NIN, once, to keep everyone on Hourpay safe.");
      await reload();
      if (ok) nav("/jobs");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <div className="auth-card">
        <ol className="steps" aria-label="Verification steps">
          <li className="done">Phone</li>
          <li className={step === 1 ? "now" : "done"}>NIN</li>
          <li className={step === 2 ? "now" : ""}>Face check</li>
        </ol>
        {step === 1 ? (
          <form onSubmit={submitNin} className="stack">
            <h1>Verify your identity</h1>
            <p className="muted">Every worker and hirer on Hourpay is verified. That's how strangers can trust each other with homes, work and money.</p>
            <label className="field"><span>Full name (as on your NIN)</span>
              <input className="input" value={fullName} onChange={(e) => setFullName(e.target.value)} required minLength={3} autoComplete="name" />
            </label>
            <label className="field"><span>NIN (11 digits)</span>
              <input className="input mono" inputMode="numeric" maxLength={11} value={nin} onChange={(e) => setNin(e.target.value.replace(/\D/g, ""))} required aria-describedby="nin-help" />
              <small id="nin-help" className="muted">We keep only the last 4 digits. Dial *346# to get your NIN.</small>
            </label>
            {err && <p className="err" role="alert">{err}</p>}
            <button className="btn primary block lg" disabled={busy || nin.length !== 11}>{busy ? "Checking…" : "Verify NIN"}</button>
          </form>
        ) : (
          <div className="stack">
            <h1>Last step: a quick face check</h1>
            <p className="muted">A 5-second live check confirms you're the person on this NIN. After this you'll only re-check at important moments, like large withdrawals or entering a home.</p>
            <button className="btn primary block lg" onClick={face} disabled={busy}>{busy ? "Face check open…" : "Start face check"}</button>
            {err && <p className="err" role="alert">{err}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
