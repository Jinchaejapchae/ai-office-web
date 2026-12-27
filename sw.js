// AI 비서실 Service Worker (iOS PWA Web Push + 브라우저 알림 클릭 포커스)
// iOS Web Push 필수 규칙: push 이벤트는 페이로드가 비어 있거나 깨져도 반드시 showNotification을 호출해야 함.

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    try {
      const txt = event.data ? event.data.text() : "";
      payload = txt ? { body: txt } : {};
    } catch {
      payload = {};
    }
  }
  if (!payload || typeof payload !== "object") payload = {};

  const title = typeof payload.title === "string" && payload.title.trim()
    ? payload.title.trim()
    : "AI 비서실 새 답변";
  const body = typeof payload.body === "string" && payload.body.trim()
    ? payload.body.trim()
    : "비서실에서 새 답변이 도착했습니다.";
  const tag = typeof payload.tag === "string" && payload.tag.trim()
    ? payload.tag.trim()
    : undefined;

  event.waitUntil(
    self.registration
      .showNotification(title, {
        body,
        tag,
        icon: "apple-touch-icon.png?v=2",
        badge: "favicon.png?v=2",
        renotify: Boolean(tag),
        data: { session_id: payload.session_id || "default" },
      })
      .then(() =>
        self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
          clients.forEach((c) => c.postMessage({ type: "ai-office-push", payload }));
        })
      )
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) return client.focus();
      }
      return self.clients.openWindow("./");
    })
  );
});
