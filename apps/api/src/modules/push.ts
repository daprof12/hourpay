import { createECDH, createCipheriv, createPrivateKey, hkdfSync, randomBytes } from "node:crypto";
import { SignJWT } from "jose";
import type { Q } from "../db.js";
import { config } from "../config.js";
import { outbox } from "./messaging.js";

/**
 * Web Push (RFC 8030) with VAPID (RFC 8292) and aes128gcm payload encryption (RFC 8291), using node:crypto only.
 * Keys: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY (base64url, raw P-256). In dev, a key pair is made once and kept in the database.
 */
const b64u = (b: Buffer) => b.toString("base64url");
const fromB64u = (s: string) => Buffer.from(s, "base64url");

export function makeVapidKeys() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
}

let cached: { publicKey: string; privateKey: string } | null = null;
export async function vapidKeys(q: Q) {
  if (cached) return cached;
  const env = process.env;
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) return (cached = { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY });
  if (config.isProd) throw new Error("Set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY to send push notifications");
  let row = await q.one(`SELECT public_key, private_key FROM push_keys WHERE id=1`);
  if (!row) {
    const k = makeVapidKeys();
    await q.query(`INSERT INTO push_keys (id, public_key, private_key) VALUES (1,$1,$2) ON CONFLICT (id) DO NOTHING`, [k.publicKey, k.privateKey]);
    row = await q.one(`SELECT public_key, private_key FROM push_keys WHERE id=1`);
  }
  return (cached = { publicKey: row.public_key, privateKey: row.private_key });
}

/** Encrypts a payload for one subscription (RFC 8291 aes128gcm, a single record). */
export function encryptPayload(payload: Buffer, p256dh: string, auth: string) {
  const uaPublic = fromB64u(p256dh);
  const as = createECDH("prime256v1");
  as.generateKeys();
  const asPublic = as.getPublicKey();
  const shared = as.computeSecret(uaPublic);
  const salt = randomBytes(16);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, fromB64u(auth), keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([payload, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

async function vapidAuth(endpoint: string, keys: { publicKey: string; privateKey: string }) {
  const pub = fromB64u(keys.publicKey);
  const key = createPrivateKey({
    format: "jwk",
    key: { kty: "EC", crv: "P-256", x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)), d: keys.privateKey },
  });
  const jwt = await new SignJWT({ sub: process.env.VAPID_SUBJECT ?? `mailto:${config.site.email}` })
    .setProtectedHeader({ alg: "ES256", typ: "JWT" })
    .setAudience(new URL(endpoint).origin)
    .setExpirationTime("12h")
    .sign(key);
  return `vapid t=${jwt}, k=${keys.publicKey}`;
}

export interface PushMessage { title: string; body: string; link?: string | null; tag?: string }

/** Sends to every browser/phone the person subscribed. Dead subscriptions (404/410) are removed. */
export async function sendPush(q: Q, userId: string, msg: PushMessage): Promise<number> {
  const subs = await q.query(`SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id=$1`, [userId]);
  if (!subs.length) return 0;
  outbox.push({ channel: "push", to: userId, body: `${msg.title}: ${msg.body}`, at: new Date().toISOString() });
  if (process.env.VITEST) return subs.length; // tests inspect the outbox; no network
  const keys = await vapidKeys(q);
  let sent = 0;
  for (const s of subs) {
    try {
      const res = await fetch(s.endpoint, {
        method: "POST",
        headers: {
          Authorization: await vapidAuth(s.endpoint, keys),
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          TTL: "86400",
          Urgency: "high",
        },
        body: new Uint8Array(encryptPayload(Buffer.from(JSON.stringify(msg)), s.p256dh, s.auth)),
      });
      if (res.status === 404 || res.status === 410) await q.query(`DELETE FROM push_subscriptions WHERE endpoint=$1`, [s.endpoint]);
      else if (res.ok) sent++;
      else console.error(`[push] ${res.status} ${await res.text().catch(() => "")}`);
    } catch (e) {
      console.error("[push] send failed", e);
    }
  }
  return sent;
}
