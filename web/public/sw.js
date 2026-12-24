// Shows a notification when an agent needs you, and opens the task when you press it. Nothing else: no caching, no
// fetch handler. services/api/src/push.rs sends { title, body, task }, where task is an id, or "" for a test.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let note = {};
  try {
    note = e.data?.json() ?? {};
  } catch {
    // Browsers want a notification for every push, so show a plain one.
  }
  const task = note.task || "";
  e.waitUntil(
    self.registration.showNotification(note.title || "Stephen", {
      body: note.body || "",
      icon: "/icon-192.png",
      // A task's newer step replaces its older one.
      tag: task || "pivot",
      data: { task },
    }),
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(open(e.notification.data?.task || ""));
});

/** Go to Stephen if it is open here, or open it. app/store.ts (followNotifications) then shows the task. */
async function open(task) {
  const [tab] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  if (!tab) return self.clients.openWindow(task ? `/?task=${encodeURIComponent(task)}` : "/");
  if (task) tab.postMessage({ openTask: task });
  await tab.focus();
}
