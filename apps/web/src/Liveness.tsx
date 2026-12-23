import { useEffect, useRef, useState } from "react";
import { api, ApiError, setFaceCheckHandler } from "./api";
import { brightness, CameraError, openCamera, showCamera } from "./camera";
import { HoldSos } from "./Safety";

/** Face checks that happen at someone's door or in their home: show SOS right on the sheet. */
const IN_PERSON = new Set(["clock_in", "handshake_hirer", "assessment_checkin"]);

type Phase = "intro" | "camera" | "nocamera" | "aligning" | "capturing" | "processing" | "passed" | "retry" | "fallback" | "error";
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
  const run = useRef(0); // goes up when a check starts or closes, so an old one stops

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
    run.current++;
    stopCamera();
    req?.resolve(ok);
    setReq(null);
  };

  async function start() {
    if (!req) return;
    const mine = ++run.current;
    stopCamera();
    setPhase("camera");
    setHint("Starting your camera… Tap Allow if you're asked");
    // The camera must show a real picture before the check starts, so a camera problem never uses up a try.
    try {
      const s = await openCamera();
      if (mine !== run.current) return s.getTracks().forEach((t) => t.stop()); // closed while the browser was asking
      stream.current = s;
      if (video.current) await showCamera(video.current, s);
    } catch (e) {
      if (mine !== run.current) return;
      stopCamera();
      // Development on a computer with no camera: carry on with a made-up frame (see grabFrame).
      if (!(import.meta.env.DEV && e instanceof CameraError && e.missing)) {
        setMsg(e instanceof CameraError ? e.message : "Your camera didn't start. Try again.");
        return setPhase("nocamera");
      }
    }
    if (mine !== run.current) return;
    setPhase("aligning");
    setHint("Fit your face inside the oval");
    let session: { checkId: string; mode: string; attempt: number; sdk?: { captureUrl?: string } };
    try {
      session = await api("POST", "/v1/liveness/sessions", { action: req.action });
    } catch (e) {
      const p = (e as ApiError).problem;
      stopCamera();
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
    const image = grabFrame();
    if (!image) {
      stopCamera();
      setMsg("Your camera stopped. Close other apps that use it, then try again.");
      return setPhase("nocamera");
    }
    setPhase("processing");
    setHint("Checking…");
    try {
      const r = await api<{ result: string; failReason?: string }>("POST", session.sdk?.captureUrl ?? "/v1/liveness/capture", { checkId: session.checkId, image });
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
    const t = setInterval(() => {
      const b = stream.current && video.current ? brightness(video.current) : null;
      if (b !== null) setLight(b < 60 ? "dark" : "ok");
    }, 600);
    return () => clearInterval(t);
  }, [req, phase]);

  function grabFrame(): string | null {
    const c = document.createElement("canvas");
    c.width = 360;
    c.height = 480;
    const g = c.getContext("2d")!;
    const v = video.current;
    if (stream.current?.getVideoTracks().some((t) => t.readyState === "live") && v && v.videoWidth) {
      const s = Math.min(v.videoWidth / 3, v.videoHeight / 4);
      g.drawImage(v, (v.videoWidth - 3 * s) / 2, (v.videoHeight - 4 * s) / 2, 3 * s, 4 * s, 0, 0, 360, 480);
    } else if (!import.meta.env.DEV || stream.current) {
      return null; // never send a picture that didn't come from the camera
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

        <p className={`hint ${["retry", "error", "nocamera"].includes(phase) ? "err" : ""}`} role="status" aria-live="polite">
          {phase === "intro" ? "Takes about 3 seconds. Use good light and remove sunglasses." : ["retry", "error", "nocamera"].includes(phase) ? msg : hint}
          {phase === "capturing" && light && <span className={`light ${light}`}>{light === "ok" ? " · ✓ Good light · hold still" : " · Too dark: face a window or light"}</span>}
        </p>

        {phase === "intro" && <button className="btn primary block lg" onClick={start}>Start face check</button>}
        {(phase === "retry" || phase === "nocamera") && <button className="btn primary block lg" onClick={start}>Try again</button>}
        {phase === "fallback" && (
          <div className="stack">
            <p className="muted">We couldn't confirm it's you after 3 tries. You can book a short video call with our team, or try again in 15 minutes.</p>
            <a className="btn secondary block" href="/support">Book a video check</a>
          </div>
        )}
        {["intro", "camera", "nocamera", "retry", "fallback", "error"].includes(phase) && (
          <button className="btn ghost block" onClick={() => close(false)}>Cancel</button>
        )}
        <p className="fine">Live camera only, nothing from your gallery. Photos are encrypted and deleted after 30–90 days. SOS never needs a face check.</p>
        {IN_PERSON.has(req.action) && <HoldSos compact />}
      </div>
    </div>
  );
}
