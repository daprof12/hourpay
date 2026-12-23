/** Opening the camera for a face check, with a reason people can act on when it doesn't work. */
export class CameraError extends Error {
  constructor(message: string, readonly missing = false) { super(message); }
}

function explain(e: unknown): CameraError {
  const name = (e as DOMException)?.name;
  if (name === "NotAllowedError" || name === "SecurityError")
    return new CameraError("Hourpay isn't allowed to use your camera. Tap the icon beside the web address, allow Camera, then try again. If it's already allowed, check that your phone or computer lets this browser use the camera.");
  if (name === "NotFoundError" || name === "OverconstrainedError") return new CameraError("We couldn't find a camera on this device. Try again on your phone.", true);
  if (name === "NotReadableError" || name === "AbortError") return new CameraError("Another app may be using your camera. Close video calls and other camera apps, then try again.");
  return new CameraError("Your camera didn't start. Close other apps that use it, then try again.");
}

export async function openCamera(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia)
    throw new CameraError(window.isSecureContext ? "This browser can't use the camera. Open Hourpay in Chrome or Safari." : "The camera only works on a secure page. Open https://hourpay.live and try again.");
  try {
    return await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
  } catch (e) {
    // Some cameras refuse the size or the "front" hint: take whatever the device offers.
    if (!["OverconstrainedError", "NotReadableError", "AbortError"].includes((e as DOMException)?.name)) throw explain(e);
    try { return await navigator.mediaDevices.getUserMedia({ video: true, audio: false }); } catch (e2) { throw explain(e2); }
  }
}

/** Average brightness of what the video shows now, 0 to 255; null before the first picture. */
export function brightness(v: HTMLVideoElement): number | null {
  if (!v.videoWidth) return null;
  const c = document.createElement("canvas");
  c.width = 32; c.height = 32;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(v, 0, 0, 32, 32);
  const d = g.getImageData(0, 0, 32, 32).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  return sum / (d.length / 4);
}

/** Show the camera and wait for a real picture. A covered or switched-off camera sends pure black. */
export async function showCamera(v: HTMLVideoElement, stream: MediaStream, waitMs = 6000): Promise<void> {
  v.srcObject = stream;
  v.play().catch(() => {}); // the wait below decides whether it worked
  const until = Date.now() + waitMs;
  let seen: number | null = null;
  while (Date.now() < until) {
    seen = brightness(v);
    if (seen !== null && seen > 3) return;
    if (v.paused) v.play().catch(() => {});
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new CameraError(seen === null
    ? "Your camera is on but no picture came through. Close other apps that use it, then try again."
    : "Your camera is only showing black. Check it isn't covered or switched off (some laptops have a camera slider or key), then try again.");
}
