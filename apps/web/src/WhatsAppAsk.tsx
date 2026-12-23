import { useEffect, useState } from "react";
import { api, ApiError } from "./api";
import { useApp } from "./App";

/** Asked once, after sign-up: WhatsApp alerts stay off until the person says yes. Either answer is saved, so it isn't asked again. */
export function WhatsAppAsk() {
  const { me, toast } = useApp();
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api<{ whatsappAsked: boolean }>("GET", "/v1/me/alert-prefs").then((p) => live && setShow(p.whatsappAsked === false)).catch(() => {});
    return () => { live = false; };
  }, [me?.id]);
  if (!show) return null;

  async function answer(on: boolean) {
    setBusy(true);
    try {
      await api("PUT", "/v1/me/whatsapp-alerts", { on });
      setShow(false);
      toast(on ? "WhatsApp alerts are on" : "Okay, no WhatsApp alerts");
    } catch (e) { toast((e as ApiError).problem?.title ?? "Couldn't save"); } finally { setBusy(false); }
  }
  return (
    <section className="card stack wa-ask" aria-labelledby="wa-ask-title">
      <h2 id="wa-ask-title">Get job alerts and updates on WhatsApp?</h2>
      <p className="muted small">We'll message {me?.phone ? me.phone.replace(/^\+234/, "0") : "your number"}. You can change this any time in My Profile, under Notifications.</p>
      <div className="row wrap">
        <button className="btn whatsapp" disabled={busy} onClick={() => answer(true)}>Yes, use WhatsApp</button>
        <button className="btn secondary" disabled={busy} onClick={() => answer(false)}>No thanks</button>
      </div>
    </section>
  );
}
