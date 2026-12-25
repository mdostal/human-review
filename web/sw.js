// The push is empty on purpose: it can't leak a message, and it can't approve anything.
self.addEventListener("push", (event) => {
  event.waitUntil(self.registration.showNotification("Something needs your decision", {
    body: "Open Human Review to see it.", tag: "waiting", renotify: true, icon: "/icon-192.png",
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (!open) return self.clients.openWindow("/");
    await open.focus();
    open.postMessage("show-queue");
  })());
});
