import { useEffect, useState } from "react";
import { api } from "./api";

const QUEUE = "hp.sosQueue";
type QueuedSos = { shiftId?: string; lat: number; lng: number; pressedAt: string };

/** Keep an SOS that couldn't reach us (no data) and send it the moment the phone is back online. */
export function queueSos(x: QueuedSos) {
  const q: QueuedSos[] = JSON.parse(localStorage.getItem(QUEUE) ?? "[]");
  q.push(x);
  localStorage.setItem(QUEUE, JSON.stringify(q.slice(-5)));
}
export async function flushSos() {
  const q: QueuedSos[] = JSON.parse(localStorage.getItem(QUEUE) ?? "[]");
  if (!q.length) return 0;
  const left: QueuedSos[] = [];
  for (const x of q) await api("POST", "/v1/sos", x).catch(() => left.push(x));
  localStorage.setItem(QUEUE, JSON.stringify(left));
  return q.length - left.length;
}
export const hasQueuedSos = () => JSON.parse(localStorage.getItem(QUEUE) ?? "[]").length > 0;

export function useOnline() {
  const [on, setOn] = useState(navigator.onLine);
  useEffect(() => {
    const up = () => setOn(true), down = () => setOn(false);
    addEventListener("online", up);
    addEventListener("offline", down);
    return () => { removeEventListener("online", up); removeEventListener("offline", down); };
  }, []);
  return on;
}

/** Shown across the app when there's no connection. Mounted once at the root; also sends any queued SOS. */
export function OfflineBanner() {
  const online = useOnline();
  const [sent, setSent] = useState(0);
  useEffect(() => {
    if (online) flushSos().then((n) => n && setSent(n));
  }, [online]);
  if (online && !sent) return null;
  if (online) return <div className="offline-banner ok" role="status">Back online. Your SOS alert has now been sent to the Safety team and your contacts. <button className="linklike" onClick={() => setSent(0)}>OK</button></div>;
  return (
    <div className="offline-banner" role="status">
      <b>You're offline.</b> You can still see what's already loaded, but clocking in, offers and payments need a connection.
      {" "}In an emergency, <a href="tel:112">call 112</a>: it works without data.{hasQueuedSos() && " Your SOS will be sent to your contacts as soon as you're back online."}
    </div>
  );
}
