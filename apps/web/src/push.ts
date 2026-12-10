// Push notifications in the browser: registers the service worker, subscribes this browser/phone to Web Push,
// and shows system notifications for new alerts while Hourpay is open in a background tab.
import { api } from "./api";

export const pushSupported = () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
export const notificationsAllowed = () => typeof Notification !== "undefined" && Notification.permission === "granted";

let reg: Promise<ServiceWorkerRegistration | null> | null = null;
export function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return Promise.resolve(null);
  reg ??= navigator.serviceWorker.register("/sw.js").catch(() => null);
  return reg;
}

const keyBytes = (b64url: string) => {
  const s = atob(b64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64url.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

export type PushState = "on" | "off" | "denied" | "unsupported";

export async function pushState(): Promise<PushState> {
  if (!pushSupported()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  const r = await registerServiceWorker();
  const sub = await r?.pushManager.getSubscription().catch(() => null);
  return sub && Notification.permission === "granted" ? "on" : "off";
}

/** Asks permission and subscribes this browser. "error": the browser has no push service (some embedded browsers). */
export async function enablePush(): Promise<PushState | "error"> {
  if (!pushSupported()) return "unsupported";
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return perm === "denied" ? "denied" : "off";
  const r = await registerServiceWorker();
  if (!r) return "error";
  try {
    const { publicKey } = await api<{ publicKey: string }>("GET", "/v1/push/key");
    const sub = (await r.pushManager.getSubscription()) ?? (await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
    await api("POST", "/v1/push/subscriptions", sub.toJSON());
    return "on";
  } catch {
    return "error"; // permission is granted, so alerts still show while Hourpay is open
  }
}

export async function disablePush() {
  const r = await registerServiceWorker();
  const sub = await r?.pushManager.getSubscription().catch(() => null);
  if (!sub) return;
  await api("DELETE", "/v1/push/subscriptions", { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

/** A system notification from the open app (used when this browser has no push subscription). */
export async function showSystemNotification(n: { title: string; body: string; link?: string | null; tag?: string }) {
  if (!notificationsAllowed()) return;
  const r = await registerServiceWorker();
  const opts = { body: n.body, tag: n.tag, icon: "/icon-192.png", badge: "/icon-64.png", data: { link: n.link ?? "/" } };
  if (r) await r.showNotification(n.title, opts).catch(() => {});
  else new Notification(n.title, opts);
}

export async function hasPushSubscription() {
  if (!pushSupported()) return false;
  const r = await registerServiceWorker();
  return !!(await r?.pushManager.getSubscription().catch(() => null));
}
