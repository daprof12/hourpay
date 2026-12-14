import { useEffect, useRef, useState } from "react";
import { api, ApiError, setFaceCheckHandler } from "./api";
import { HoldSos } from "./Safety";

/** Face checks that happen at someone's door or in their home: show SOS right on the sheet. */
const IN_PERSON = new Set(["clock_in", "handshake_hirer", "assessment_checkin"]);

type Phase = "intro" | "aligning" | "capturing" | "processing" | "passed" | "retry" | "fallback" | "error";
interface Req {
  action: string;
  reason: string;
  resolve: (ok: boolean) => void;
}

const CHALLENGES = ["Look straight at the camera", "Turn your head slightly left", "Now slightly right", "Blink once"];

/**
 * Mounted once at the app root. Any API call that returns 428 opens this sheet, runs the face check,
 * and resolves so the original request can retry. In dev it talks to the mock vendor; in production
 * this is where the chosen vendor's web SDK is launched with the sessionToken.
 */
export function LivenessHost() {
  const [req, setReq] = useState<Req | null>(null);
  const [phase, setPhase] = useState<Phase>("intro");
  const [hint, setHint] = useState("");
  const [msg, setMsg] = useState("");
  const [attempt, setAttempt] = useState(1);
  const [progress, setProgress] = useState(0);
  const [step, setStep] = useState<{ n: number; of: number } | null>(null);
  const [light, setLight] = useState<"ok" | "dark" | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);

  useEffect(() => {
    setFaceCheckHandler((action, reason) => new Promise<boolean>((resolve) => {
      setPhase("intro");
      setMsg("");
      setProgress(0);
      setReq({ action, reason, resolve });
    }));
    return () => { setFaceCheckHandler(null); };
  }, []);

  const stopCamera = () => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  };
  const close = (ok: boolean) => {
    stopCamera();
    req?.resolve(ok);
    setReq(null);
  };

  async function start() {
    if (!req) return;
    setPhase("aligning");
    setHint("Fit your face inside the oval");
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: 640, height: 480 }, audio: false });
      if (video.current) {
        video.current.srcObject = stream.current;
        await video.current.play();
      }
    } catch {
      stream.current = null; // no camera: dev builds fall back to a synthetic frame below
    }
    let session: { checkId: string; mode: string; attempt: number; sdk?: { captureUrl?: string } };
    try {
      session = await api("POST", "/v1/liveness/sessions", { action: req.action });
    } catch (e) {
      const p = (e as ApiError).problem;
      if (p?.code === "liveness_fallback") return setPhase("fallback");
      setMsg(p?.title ?? "Couldn't start the face check");
      return setPhase("error");
    }
    setAttempt(session.attempt);
    setPhase("capturing");
    const steps = session.mode === "active" ? CHALLENGES : CHALLENGES.slice(0, 1);
    for (let i = 0; i < steps.length; i++) {
      setHint(steps[i]);
      setStep({ n: i + 1, of: steps.length });
      setProgress((i + 1) / steps.length);
      await new Promise((r) => setTimeout(r, 1100));
    }
    setStep(null);
    setPhase("processing");
    setHint("Checking…");
    try {
      const r = await api<{ result: string; failReason?: string }>("POST", session.sdk?.captureUrl ?? "/v1/liveness/capture", { checkId: session.checkId, image: grabFrame() });
      if (r.result === "pass") {
        setPhase("passed");
        setTimeout(() => close(true), 700);
      } else {
        setMsg(r.failReason ?? "That didn't work");
        setPhase("retry");
        stopCamera();
      }
    } catch (e) {
      setMsg((e as ApiError).problem?.title ?? "Face check failed");
      setPhase("error");
      stopCamera();
    }
  }

  useEffect(() => {
    if (!req || !["aligning", "capturing"].includes(phase)) { setLight(null); return; }
    const c = document.createElement("canvas");
    c.width = 32; c.height = 32;
    const g = c.getContext("2d", { willReadFrequently: true })!;
    const t = setInterval(() => {
      const v = video.current;
      if (!stream.current || !v || !v.videoWidth) return;
      g.drawImage(v, 0, 0, 32, 32);
      const d = g.getImageData(0, 0, 32, 32).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      setLight(sum / (d.length / 4) < 60 ? "dark" : "ok");
    }, 600);
    return () => clearInterval(t);
  }, [req, phase]);

  function grabFrame(): string {
    const c = document.createElement("canvas");
    c.width = 360;
    c.height = 480;
    const g = c.getContext("2d")!;
    const v = video.current;
    if (stream.current && v && v.videoWidth) {
      const s = Math.min(v.videoWidth / 3, v.videoHeight / 4);
      g.drawImage(v, (v.videoWidth - 3 * s) / 2, (v.videoHeight - 4 * s) / 2, 3 * s, 4 * s, 0, 0, 360, 480);
    } else {
      // Synthetic frame for devices without a camera in development only (the mock vendor accepts it).
      const img = g.createImageData(360, 480);
      for (let i = 0; i < img.data.length; i++) img.data[i] = (Math.random() * 255) | 0;
      g.putImageData(img, 0, 0);
    }
    return c.toDataURL("image/jpeg", 0.7);
  }

  if (!req) return null;
  const circ = 2 * Math.PI * 140;
  return (
    <div className="scrim" role="dialog" aria-modal="true" aria-labelledby="lv-title">
      <div className="sheet liveness">
        <div className="handle" />
        <div className="row-between">
          <h2 id="lv-title">Quick face check</h2>
          <span className="row">
            {step && step.of > 1 && <span className="chip" aria-live="polite">Step {step.n} of {step.of}</span>}
            {attempt > 1 && <span className="chip">Try {attempt} of 3</span>}
          </span>
        </div>
        <p className="why">{req.reason}</p>

        <div className={`cam ${phase}`}>
          <video ref={video} playsInline muted aria-hidden="true" />
          <svg viewBox="0 0 300 360" className="oval" aria-hidden="true">
            <ellipse cx="150" cy="180" rx="110" ry="140" className="oval-track" />
            <ellipse cx="150" cy="180" rx="110" ry="140" className="oval-fill" pathLength={100} strokeDasharray="100" strokeDashoffset={100 - progress * 100} />
          </svg>
          {phase === "passed" && <span className="stamp approved big">Verified · {new Date().toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })}</span>}
        </div>

        <p className={`hint ${phase === "retry" || phase === "error" ? "err" : ""}`} role="status" aria-live="polite">
          {phase === "intro" ? "Takes about 3 seconds. Use good light and remove sunglasses." : phase === "retry" || phase === "error" ? msg : hint}
          {phase === "capturing" && light && <span className={`light ${light}`}>{light === "ok" ? " · ✓ Good light · hold still" : " · Too dark: face a window or light"}</span>}
        </p>

        {phase === "intro" && <button className="btn primary block lg" onClick={start}>Start face check</button>}
        {phase === "retry" && <button className="btn primary block lg" onClick={start}>Try again</button>}
        {phase === "fallback" && (
          <div className="stack">
            <p className="muted">We couldn't confirm it's you after 3 tries. You can book a short video call with our team, or try again in 15 minutes.</p>
            <a className="btn secondary block" href="/support">Book a video check</a>
          </div>
        )}
        {(phase === "intro" || phase === "retry" || phase === "fallback" || phase === "error") && (
          <button className="btn ghost block" onClick={() => close(false)}>Cancel</button>
        )}
        <p className="fine">Live camera only, nothing from your gallery. Photos are encrypted and deleted after 30–90 days. SOS never needs a face check.</p>
        {IN_PERSON.has(req.action) && <HoldSos compact />}
      </div>
    </div>
  );
}
