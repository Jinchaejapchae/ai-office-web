"use strict";

// 구글 로그인, 초대 링크, 로그아웃.

// ------------------------------------------------------------------ 로그인

function showRoom(email) {
  $("#login-gate").hidden = true;
  $("#room").hidden = false;
  purgeFeedSnapshots(feedSnapScope());
  $("#who").textContent = email || sessionStorage.getItem("ai-office-email") || "";
  startWebSSE();
  refreshFeed();
}

let lastLoginEmail = "";

// 서버가 이 토큰을 거절했다. 로그아웃 전에 보낸 요청의 답이 늦게 와서 새 로그인까지 끊지 않게 한다.
function sessionExpired(token) {
  if (token === sessionToken) logout();
}

function logout() {
  lastLoginEmail = sessionStorage.getItem("ai-office-email") || lastLoginEmail;
  sessionToken = "";
  sessionStorage.removeItem("ai-office-session");
  sessionStorage.removeItem("ai-office-email");
  sessionStorage.removeItem("ai-office-room-key");
  sessionStorage.removeItem("ai-office-room");
  clearTimeout(pollTimer);
  stopWebSSE();
  clearBlobUrlCache();
  // 다음 로그인 전까지 이전 대화가 화면(DOM)에 남지 않게 비운다
  $("#feed").innerHTML = "";
  $("#feed").classList.remove("is-empty");
  if ($("#settings-dialog")?.open) $("#settings-dialog").close();
  if ($("#family-invite-section")) $("#family-invite-section").hidden = true;
  if ($("#app-release-section")) $("#app-release-section").hidden = true;
  if ($("#info-dialog")?.open) $("#info-dialog").close();
  feedNodes.clear();
  resetFeedState();
  remoteSession = null;
  renderSessionMoveBar();
  resetCodingSync();
  if ($("#active-session-pill")) $("#active-session-pill").textContent = "";
  purgeFeedSnapshots();
  htmlArtifactContentCache.clear();
  clearOptimisticBubble();
  ackSent.clear();
  artifactItemCache.clear();
  pendingAttachments = [];
  renderAttachBar();
  clearReplyTarget();
  $("#room").hidden = true;
  $("#login-gate").hidden = false;
  initGoogleLogin(); // 로그인된 채로 연 화면에는 아직 로그인 버튼이 없다
}

async function onGoogleCredential(response) {
  try {
    const resp = await fetch(CONFIG.RELAY_URL + "/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id_token: response.credential }),
    });
    if (!resp.ok) throw new Error("허용되지 않은 계정이거나 로그인에 실패했습니다.");
    const data = await resp.json();
    sessionToken = data.session_token;
    sessionStorage.setItem("ai-office-session", sessionToken);
    if (data.email) sessionStorage.setItem("ai-office-email", data.email);
    if (lastLoginEmail && data.email !== lastLoginEmail) {
      location.reload(); // 다른 계정이면 화면에 남은 앞사람의 세션 목록·결론·파일까지 모두 버린다
      return;
    }
    $("#login-error").textContent = "";
    showRoom(data.email);
    if (notifyMode !== "off") syncPushSubscription(false); // 로그아웃할 때 끊은 알림을 다시 잇는다
  } catch (err) {
    $("#login-error").textContent = err.message;
  }
}

// 초대 링크 해시(#room=...&key=...) — 키는 sessionStorage에만 두고 주소창에서 지운다
function consumeInviteHash() {
  if (!location.hash || location.hash.length < 2) return;
  const params = new URLSearchParams(location.hash.slice(1));
  const key = params.get("key");
  const room = params.get("room");
  if (!key && !room) return;
  if (key) sessionStorage.setItem("ai-office-room-key", key);
  if (room) sessionStorage.setItem("ai-office-room", room);
  history.replaceState(null, "", location.pathname + location.search);
}

function boot() {
  consumeInviteHash();
  $$('input[name="meeting-turns"]').forEach((el) => {
    el.checked = Number(el.value) === meetingTurns;
  });
  $$('input[name="discuss-mode"]').forEach((el) => {
    el.checked = el.value === discussionMode;
  });
  updateSettingsBadge();
  if (sessionToken) { showRoom(""); return; }
  initGoogleLogin(IN_APP);
}

// 윈도우 앱과 안드로이드 앱은 시작 주소에 ?app=windows / ?app=android 를 붙여서 연다
const IN_APP = ["windows", "android"].includes(new URLSearchParams(location.search).get("app"));
let googleLoginReady = false;

function initGoogleLogin(prompt = false) {
  if (googleLoginReady) return;
  if (!window.google?.accounts?.id) { setTimeout(() => initGoogleLogin(prompt), 300); return; }
  googleLoginReady = true;
  google.accounts.id.initialize({
    client_id: CONFIG.GOOGLE_CLIENT_ID,
    callback: onGoogleCredential,
    auto_select: IN_APP, // 앱은 한 번 로그인한 계정으로 다음부터 바로 들어간다 (직접 로그아웃하면 풀림)
  });
  google.accounts.id.renderButton($("#google-btn"),
    { theme: "outline", size: "large", text: "signin_with" });
  if (prompt && !sessionToken) google.accounts.id.prompt(); // 앱을 켤 때만. 로그아웃 직후에는 묻지 않는다
}

let deviceSignOut = Promise.resolve();
// 알림 등록은 브라우저에 하나뿐이라, 한 탭에서 로그아웃하면 이 브라우저의 다른 탭도 로그아웃한다
const signOutChannel = "BroadcastChannel" in window ? new BroadcastChannel("ai-office-signout") : null;

$("#logout").addEventListener("click", () => {
  window.google?.accounts?.id?.disableAutoSelect();
  const token = sessionToken;
  signOutChannel?.postMessage("signout");
  logout();
  deviceSignOut = endServerSession(token, { dropPush: true });
});

signOutChannel?.addEventListener("message", () => {
  const token = sessionToken;
  if (!token) return;
  logout();
  endServerSession(token, { dropPush: false }); // 알림은 누른 탭이 끊는다
});

// 이 기기의 토큰을 서버에서 막고 알림 등록을 지운다. 같은 계정의 다른 기기는 그대로다.
async function endServerSession(token, { dropPush }) {
  pushSubscribed = false;
  let sub = null;
  if (dropPush) {
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      sub = await reg?.pushManager?.getSubscription();
    } catch { /* 알림을 못 쓰는 브라우저 */ }
  }
  const [server] = await Promise.allSettled([
    token ? fetch(CONFIG.RELAY_URL + "/api/auth/logout", {
      method: "POST",
      keepalive: true, // 로그아웃하자마자 창을 닫아도 요청은 간다
      signal: AbortSignal.timeout?.(8000),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ push_endpoint: sub?.endpoint || "" }),
    }) : null,
    sub?.unsubscribe(),
  ]);
  // 401은 이미 막힌 토큰이라 괜찮다
  const failed = server.status === "rejected" || (server.value && !server.value.ok && server.value.status !== 401);
  if (failed && !sessionToken) {
    $("#login-error").textContent = "이 기기에서는 로그아웃했지만 서버에 알리지 못했어요. 이전 로그인은 늦어도 24시간 안에 만료됩니다.";
  }
}
