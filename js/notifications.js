"use strict";

// 답변 알림과 로컬 작업 허용 설정.

// ------------------------------------------------------------------ 답변 알림 (브라우저 · 아이폰 PWA 웹 푸시)
const NOTIFY_MODE_KEY = "ai-office-notify-mode";
let notifyMode = localStorage.getItem(NOTIFY_MODE_KEY) || "all";
if (!["all", "muse", "off"].includes(notifyMode)) notifyMode = "all";
let notifyHydratedSessionId = null;
const seenNotifiedIds = new Set();
let swRegistration = null;
let pushSubscribed = false;

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function stripReplyPreview(text) {
  return String(text || "")
    .replace(/```[\s\S]*?```/g, " [결과물] ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 110);
}

function updateNotifyUI() {
  $$('input[name="notify-mode"]').forEach((el) => {
    el.checked = el.value === notifyMode;
  });
  const hint = $("#notify-status-hint");
  const btn = $("#notify-enable-btn");
  if (!hint) return;
  if (!("Notification" in window)) {
    hint.textContent = "아이폰에서는 Safari 공유 → '홈 화면에 추가'로 설치한 앱에서 알림을 켤 수 있어요.";
    if (btn) btn.disabled = true;
    return;
  }
  const perm = Notification.permission;
  if (notifyMode === "off") {
    hint.textContent = "답변 알림이 꺼져 있습니다.";
  } else if (perm === "granted") {
    hint.textContent = pushSubscribed
      ? "켜짐 (화면이 꺼져 있어도 24시간 웹 푸시 수신 중)"
      : "브라우저·앱 알림 켜짐 (서버 VAPID 설정 시 잠금화면 푸시 자동 연동)";
    if (btn) btn.textContent = pushSubscribed ? "푸시 다시 동기화" : "알림 켜짐 (재확인)";
  } else if (perm === "denied") {
    hint.textContent = "브라우저/기기 설정에서 알림이 차단되어 있습니다. 사이트 설정에서 허용해 주세요.";
  } else {
    hint.textContent = "위 '알림 켜기'를 한 번 눌러 권한을 허용하면 비서 답변마다 바로 알려드려요.";
  }
}

async function ensureServiceWorker() {
  if (!("serviceWorker" in navigator)) return null;
  if (swRegistration) return swRegistration;
  try {
    swRegistration = await navigator.serviceWorker.register("./sw.js?v=20261227a");
    navigator.serviceWorker.addEventListener("message", (ev) => {
      if (ev.data && ev.data.type === "ai-office-push") {
        refreshFeed();
      }
    });
    return swRegistration;
  } catch {
    return null;
  }
}

async function showLocalWebNotification(title, body, tag) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try {
    const reg = await ensureServiceWorker();
    if (reg && typeof reg.showNotification === "function") {
      await reg.showNotification(title, {
        body,
        tag,
        icon: "apple-touch-icon.png?v=2",
        badge: "favicon.png?v=2",
        renotify: Boolean(tag),
      });
      return;
    }
  } catch {}
  try {
    new Notification(title, { body, tag, icon: "apple-touch-icon.png?v=2" });
  } catch {}
}

async function syncPushSubscription(requestPrompt = false) {
  await deviceSignOut; // 로그아웃 직후 다시 로그인해도 해제가 등록을 지우지 않게 차례를 지킨다
  if (!("Notification" in window)) {
    updateNotifyUI();
    return;
  }
  if (requestPrompt && Notification.permission === "default") {
    await Notification.requestPermission();
  }
  if (Notification.permission !== "granted") {
    pushSubscribed = false;
    updateNotifyUI();
    return;
  }
  const reg = await ensureServiceWorker();
  if (!reg || !("pushManager" in reg)) {
    updateNotifyUI();
    return;
  }
  try {
    const keyInfo = await api("/api/push/vapid-public-key");
    if (!keyInfo || !keyInfo.enabled || !keyInfo.public_key) {
      pushSubscribed = false;
      updateNotifyUI();
      return;
    }
    let sub = await reg.pushManager.getSubscription();
    if (notifyMode === "off") {
      if (sub) {
        await api("/api/push/unsubscribe", {
          method: "POST",
          body: JSON.stringify({ endpoint: sub.endpoint }),
        }).catch(() => {});
        await sub.unsubscribe().catch(() => {});
      }
      pushSubscribed = false;
      updateNotifyUI();
      return;
    }
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyInfo.public_key),
      });
    }
    await api("/api/push/subscribe", {
      method: "POST",
      body: JSON.stringify({ subscription: sub.toJSON(), mode: notifyMode }),
    });
    pushSubscribed = true;
  } catch {
    // Web Push optional if relay doesn't have VAPID yet; foreground/background Notification API still works
  }
  updateNotifyUI();
}

function deliverWebNotifications(items) {
  const completed = (items || []).filter(
    (it) => it && it.source && it.source !== "web" && it.status === "done" && !it.passed && String(it.reply || "").trim()
  );
  if (notifyHydratedSessionId !== currentSessionId) {
    completed.forEach((it) => seenNotifiedIds.add(it.id));
    notifyHydratedSessionId = currentSessionId;
    return;
  }
  const fresh = [];
  for (const it of completed) {
    if (!seenNotifiedIds.has(it.id)) {
      seenNotifiedIds.add(it.id);
      fresh.push(it);
    }
  }
  if (notifyMode === "off" || !fresh.length) return;
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  // If Web Push is active and tab is hidden, SW already displays the push banner to avoid double alerts
  if (pushSubscribed && document.visibilityState === "hidden") return;

  for (const it of fresh) {
    if (notifyMode === "muse" && it.source !== "muse") continue;
    const sender = NAMES[it.source] || it.source;
    const preview = stripReplyPreview(it.reply) || "새 결과물·시각화가 도착했습니다.";
    showLocalWebNotification(`${sender} 답변`, preview, `reply-${it.id}`);
  }
}

$$('input[name="notify-mode"]').forEach((el) => {
  el.addEventListener("change", () => {
    if (!el.checked) return;
    notifyMode = el.value;
    localStorage.setItem(NOTIFY_MODE_KEY, notifyMode);
    updateNotifyUI();
    syncPushSubscription(false);
  });
});

$("#notify-enable-btn")?.addEventListener("click", async () => {
  await syncPushSubscription(true);
  if ("Notification" in window && Notification.permission === "granted") {
    setStatus(pushSubscribed ? "24시간 웹 푸시 알림이 켜졌어요!" : "답변 알림이 켜졌어요!");
  }
});

$("#notify-test-btn")?.addEventListener("click", async () => {
  if ("Notification" in window && Notification.permission === "default") {
    await Notification.requestPermission();
  }
  updateNotifyUI();
  await showLocalWebNotification(
    "AI 비서실 알림 테스트",
    notifyMode === "muse"
      ? "뮤즈 요약이 도착하면 이렇게 알림을 보내드려요."
      : "각 비서 답변이 오면 바로 알림을 보내드려요.",
    `test-${Date.now()}`
  );
});

const LOCAL_EXEC_CAPTIONS = {
  off: "파일 다운로드·편집 등 로컬 실행을 끕니다.",
  approve: "영상·파일 편집 요청 시 승인 버튼을 눌러 바로 실행합니다.",
  allow: "격리 폴더 내 영상·파일 편집/생성을 확인 없이 바로 실행합니다 (결제·메일·키는 항상 차단).",
};

function syncLocalExecUI(mode) {
  const norm = (mode === "off" || mode === "allow") ? mode : "approve";
  $$('input[name="local-exec-mode"]').forEach((el) => { el.checked = (el.value === norm); });
  const hint = $("#local-exec-hint");
  if (hint) hint.textContent = LOCAL_EXEC_CAPTIONS[norm];
}

$$('input[name="local-exec-mode"]').forEach((el) => {
  el.addEventListener("change", async () => {
    if (!el.checked || !sessionToken) return;
    const mode = el.value;
    syncLocalExecUI(mode);
    try {
      const resp = await fetch(CONFIG.RELAY_URL + "/api/chat/room-policy", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({ local_exec: mode }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const label = mode === "allow" ? "바로 허용" : (mode === "off" ? "대화 전용" : "승인 후 실행");
      setStatus(`로컬 실행 권한이 '${label}'으로 변경됐어요.`);
    } catch (e) {
      setStatus(`로컬 실행 권한 저장 실패: ${e.message || e}`, true);
    }
  });
});

ensureServiceWorker().then(() => {
  updateNotifyUI();
  if (sessionToken && "Notification" in window && Notification.permission === "granted" && notifyMode !== "off") {
    syncPushSubscription(false);
  }
});
