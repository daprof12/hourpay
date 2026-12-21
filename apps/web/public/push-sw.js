// Shows push notifications and opens the right screen when one is tapped. The build makes the service worker itself
// (/sw.js, which keeps the app shell for offline use) and that loads this file: see "workbox" in vite.config.ts.
// Don't name this sw.js: the build would replace it.

self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || "Hourpay", {
    body: d.body || "",
    tag: d.tag || undefined,
    icon: "/icon-192.png",
    badge: "/icon-64.png",
    data: { link: d.link || "/" },
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.link) || "/", self.location.origin).href;
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) {
      if (new URL(c.url).origin === self.location.origin && "focus" in c) {
        await c.focus();
        if ("navigate" in c) { try { await c.navigate(url); } catch { c.postMessage({ type: "hp:navigate", url }); } }
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
