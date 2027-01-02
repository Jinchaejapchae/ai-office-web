"use strict";

const CONFIG = window.AI_OFFICE_CONFIG;
const NAMES = { web: "대표님", muse: "뮤즈", pickle: "피클", rok: "록비서", click: "클릭", butjjang: "붓짱", bird: "버드", gemini: "Gemini", claude: "Claude", gpt: "ChatGPT", antigravity: "Antigravity" };
const AVATARS = { web: "👑", muse: "🟣", pickle: "🟢", rok: "🔵", click: "🟠", butjjang: "🌸", bird: "🐦", gemini: "🔷", claude: "🧡", gpt: "🤖", antigravity: "🚀" };

let sessionToken = sessionStorage.getItem("ai-office-session") || "";
let mode = "meeting";           // "meeting" | "one-on-one"
let oneOnOneTarget = null;
let meetingTurns = 20;
let discussionMode = sessionStorage.getItem("ai-office-discuss") || "free"; // "free" | "round"
let activeMeetingId = null;
let pollTimer = null;
let feedInFlight = null;        // 진행 중인 피드 요청 (겹쳐 보내지 않기)
let feedQueued = false;         // 요청 중에 새로고침이 또 필요해졌는지
let pollFailures = 0;           // 연속 실패 횟수 (재시도 간격 늘리기)
let lastFeedSig = "";           // 직전 피드 내용 — 같으면 다시 그리지 않음
let feedPinned = true;          // 사용자가 대화창 맨 아래를 보고 있는지
const feedNodes = new Map();    // 항목 키 → {sig, node} (바뀐 말풍선만 새로 그림)
const ackSent = new Set();      // 이미 읽음 처리 요청을 보낸 항목
let sending = false;            // 전송 중 (중복 전송 막기)
let uploadsInFlight = 0;        // 업로드 중인 첨부 수
let lastItems = [];             // 대화 저장용 최근 피드
let replyTarget = null;         // {id, name, text} 답글 대상 말풍선
let selectedAgendaId = null;    // 회의 시작 시 연동할 안건
let lastAgendas = [];
let pendingAttachments = [];    // 업로드 완료, 전송 대기 중인 첨부 메타데이터
let conclusionExpanded = sessionStorage.getItem("ai-office-conclusion-expanded") === "1";
let currentSessionId = localStorage.getItem("ai-office-session-id") || "default";
let sessionsList = [];
let workspaceTab = "files"; // "files" | "board"
let selectedArtifactId = null;
const dismissedArtifactIds = new Set();
const serverDeletedArtifactIds = new Set();
let wsFileListFilter = "all";
const selectedFileIds = new Set();
let lastVisibleFileRows = [];
let bulkDeletingFiles = false;
let lastRenderedArtifactsKey = "";
let lastRenderedPreviewKey = "";

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const API_TIMEOUT_MS = 30000;   // Render 무료 서버가 깨어나는 시간까지 고려

async function api(path, options = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), options.timeout || API_TIMEOUT_MS);
  const token = sessionToken;
  let resp;
  try {
    resp = await fetch(CONFIG.RELAY_URL + path, {
      ...options,
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...(options.headers || {}),
      },
    });
  } catch (err) {
    throw new Error(err.name === "AbortError" ? "서버 응답이 늦어요" : "네트워크 연결을 확인해 주세요");
  } finally {
    clearTimeout(timer);
  }
  if (resp.status === 401) {
    sessionExpired(token);
    throw new Error("세션 만료");
  }
  if (!resp.ok) {
    const data = await resp.json().catch(() => ({}));
    throw new Error(data.detail || `요청 실패 (${resp.status})`);
  }
  return resp.json();
}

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

// ------------------------------------------------------------------ 설정 메뉴 (체크리스트 다이얼로그)

const settingsDialog = $("#settings-dialog");

$("#settings-btn").addEventListener("click", () => {
  if (settingsDialog) settingsDialog.removeAttribute("data-drill");
  syncSettingsHeader();
  updateSettingsNavSummaries();
  settingsDialog.showModal();
  loadFamilyInviteSection();
  loadAppReleaseSection();
  loadRoomSkills();
});

// Fallback for browsers without <dialog closedby="any"> support (e.g. Safari)
if (!("closedBy" in HTMLDialogElement.prototype)) {
  const outside = (e, dialog) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  for (const dialog of [settingsDialog, $("#info-dialog")].filter(Boolean)) {
    let pressedOutside = false;
    dialog.addEventListener("pointerdown", (e) => {
      pressedOutside = outside(e, dialog);
    });
    dialog.addEventListener("pointerup", (e) => {
      if (pressedOutside && outside(e, dialog)) dialog.close();
    });
  }
}

function updateSettingsBadge() {
  const btn = $("#settings-btn");
  if (!btn) return;
  const modeText = mode === "one-on-one" && oneOnOneTarget
    ? `${NAMES[oneOnOneTarget] || oneOnOneTarget} 1:1`
    : `전체 회의 (${selectedParticipants().length}명 · ${discussionMode === "free" ? "자유 토론" : "순서제"} )`;
  btn.title = `회의 설정 — ${modeText}`;
  btn.setAttribute("aria-label", `회의 설정 (${modeText})`);
}

const PARTICIPANTS_STORAGE_KEY = "ai-office-participants-v1";
const ALL_AGENT_ORDER = ["muse", "gemini", "claude", "antigravity", "gpt", "pickle", "rok", "click", "butjjang", "bird"];
let lastStatusData = { agent_status: {}, items: [] };

function restoreSavedParticipants() {
  try {
    const raw = localStorage.getItem(PARTICIPANTS_STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!Array.isArray(saved) || !saved.length) return;
    const set = new Set(saved);
    $$(".participant-check").forEach((el) => { el.checked = set.has(el.value); });
  } catch {}
}

function saveParticipants() {
  try {
    localStorage.setItem(PARTICIPANTS_STORAGE_KEY, JSON.stringify(selectedParticipants()));
  } catch {}
}

function onParticipantsChanged() {
  saveParticipants();
  updateSettingsBadge();
  renderAgentStatus(lastStatusData);
  renderAgentConnectPanel();
}

restoreSavedParticipants();

$$(".participant-check").forEach((input) =>
  input.addEventListener("change", onParticipantsChanged));

$$('input[name="chat-mode"]').forEach((input) =>
  input.addEventListener("change", () => {
    if (!input.checked) return;
    const isMeeting = input.value === "meeting";
    mode = isMeeting ? "meeting" : "one-on-one";
    if (isMeeting) {
      oneOnOneTarget = null;
    } else {
      const picked = $('input[name="one-on-one-agent"]:checked');
      oneOnOneTarget = picked ? picked.value : "muse";
    }
    $("#one-on-one-row").hidden = isMeeting;
    $("#participant-row").hidden = !isMeeting;
    $("#turn-row").hidden = !activeMeetingId;
    $("#discussion-row").hidden = !isMeeting;
    updateSettingsBadge();
    renderAgentStatus(lastStatusData);
  }));

$$('input[name="one-on-one-agent"]').forEach((input) =>
  input.addEventListener("change", () => {
    if (!input.checked) return;
    oneOnOneTarget = input.value;
    updateSettingsBadge();
    renderAgentStatus(lastStatusData);
  }));

$$('input[name="meeting-turns"]').forEach((input) =>
  input.addEventListener("change", () => {
    if (!input.checked) return;
    meetingTurns = Number(input.value);
    sessionStorage.setItem("ai-office-turns", meetingTurns);
    updateSettingsBadge();
  }));

$$('input[name="discuss-mode"]').forEach((input) =>
  input.addEventListener("change", () => {
    if (!input.checked) return;
    discussionMode = input.value;
    sessionStorage.setItem("ai-office-discuss", discussionMode);
    updateSettingsBadge();
  }));

$("#end-btn").addEventListener("click", async () => {
  if (!activeMeetingId) return;
  settingsDialog.close();
  try {
    await api("/api/chat/end", {
      method: "POST",
      body: JSON.stringify({ meeting_id: activeMeetingId }),
    });
    refreshFeed();
  } catch (err) { setStatus(err.message); }
});

$("#extend-btn").addEventListener("click", async () => {
  if (!activeMeetingId) return;
  settingsDialog.close();
  try {
    await api("/api/chat/extend", {
      method: "POST",
      body: JSON.stringify({ meeting_id: activeMeetingId, add_turns: 4 }),
    });
    refreshFeed();
  } catch (err) { setStatus(err.message); }
});

for (const id of ["#save-btn", "#summarize-btn", "#clear-btn"]) {
  $(id)?.addEventListener("click", () => settingsDialog.close());
}

function selectedParticipants() {
  return $$(".participant-check:checked").map((el) => el.value);
}

// ------------------------------------------------------------------ 피드

function setStatus(text) { $("#status-line").textContent = text; }

let itemsById = new Map();

function feedItemNode(item) {
  if (item.kind === "conclusion") return conclusionFeedCard(item);
  if (item.kind === "summary") return summaryCard(item);
  if (item.source === "web") return bubble("web", item.message, item);
  if (item.passed) return passBadge(item.source, item);
  if (item.reply || (item.attachments || []).length) {
    return bubble(item.source, item.reply || "", item);
  }
  if (item.status === "pending") {
    return bubble(item.source, "답변을 준비하고 있어요…", item, true);
  }
  return null;
}

// 바뀐 항목만 새 노드로 만들고 나머지는 그대로 둔다.
// 5초마다 전부 지우고 다시 그리면 재생 중인 영상이 멈추고, 사진이 깜빡이고,
// 글을 드래그해 고르던 것이 풀리고, 화면 읽기 프로그램이 대화 전체를 다시 읽는다.
let feedHydrated = false;
let optimisticNode = null;
let optimisticMessageText = "";

function prefersReducedMotion() {
  return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

function markEnteringNode(node) {
  if (!node || prefersReducedMotion()) return;
  node.classList.add("is-entering");
  const clear = () => node.classList.remove("is-entering");
  node.addEventListener("animationend", clear, { once: true });
  setTimeout(clear, 460);
}

function clearOptimisticBubble() {
  if (optimisticNode && optimisticNode.parentNode) {
    optimisticNode.remove();
  }
  optimisticNode = null;
  optimisticMessageText = "";
}

function showOptimisticBubble(message) {
  const feed = $("#feed");
  if (!feed) return;
  clearOptimisticBubble();
  const fakeItem = {
    id: `opt-${Date.now()}`,
    source: "web",
    message: message || "(첨부 파일)",
    created_at: new Date().toISOString(),
    status: "done",
  };
  const node = bubble("web", fakeItem.message, fakeItem, false);
  node.classList.add("is-optimistic");
  markEnteringNode(node);
  optimisticNode = node;
  optimisticMessageText = (message || "").trim();
  feed.classList.remove("is-empty");
  feed.appendChild(node);
  scrollFeedToBottomIfPinned(true, true);
}

const FEED_PAGE_SIZE = 50;
let feedHasMore = false;
let feedOldestSeq = null;
let feedNewestSeq = null;
let feedLastClearedBeforeSeq = 0;
let loadingOlderFeed = false;
let showArchivedSessions = false;
let archivedSessionsCount = 0;
let feedLoadMoreNode = null;
const htmlArtifactContentCache = new Map();
const htmlArtifactInFlight = new Set();

const FEED_SNAP_PREFIX = "ai-office-feed-snap-";
const FEED_SNAP_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// 한 기기에서 다른 계정으로 로그인해도 앞사람의 대화가 보이지 않게 계정별로 나눠 둔다
function feedSnapScope() {
  const who = sessionStorage.getItem("ai-office-email") || sessionStorage.getItem("ai-office-room") || "";
  return `${FEED_SNAP_PREFIX}v2:${encodeURIComponent(who.toLowerCase())}:`;
}

function feedSnapKey(sid) {
  return feedSnapScope() + (sid || "default");
}

// keepScope로 시작하는 것만 남기고 저장해 둔 대화를 지운다 (비우면 전부)
function purgeFeedSnapshots(keepScope = "") {
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(FEED_SNAP_PREFIX)) continue;
      if (!keepScope || !key.startsWith(keepScope)) localStorage.removeItem(key);
    }
  } catch { /* 저장소를 못 쓰는 브라우저 */ }
}

function dropFeedSnapshot(sid) {
  try { localStorage.removeItem(feedSnapKey(sid)); } catch { /* 위와 같음 */ }
}

// 커서와 목록을 비운다. 남겨 두면 증분으로 받은 새 대화가 이전 세션의 대화와 섞인다.
// 번호도 올려서, 그 전에 보낸 요청의 답이 늦게 와도 버리게 한다(세션 이동, 비우기, 로그아웃).
let feedEpoch = 0;

function resetFeedState() {
  feedEpoch += 1;
  feedHydrated = false;
  feedHasMore = false;
  feedOldestSeq = null;
  feedNewestSeq = null;
  lastItems = [];
  activeMeetingId = null; // 남겨 두면 다음에 보낸 글이 앞 세션의 회의로 들어간다
  resetApprovalState();
  renderApprovalBar([]);
  lastFeedSig = "";
  lastFeedEtag = "";
}

function saveFeedSnapshot(sid, data) {
  try {
    if (!data || !Array.isArray(data.items)) return;
    const snap = {
      items: data.items.slice(-FEED_PAGE_SIZE),
      sessions: data.sessions || [],
      archived_sessions_count: data.archived_sessions_count || 0,
      has_more: !!data.has_more,
      oldest_seq: data.oldest_seq ?? null,
      newest_seq: data.newest_seq ?? null,
      cleared_before_seq: data.cleared_before_seq || 0,
      agent_status: data.agent_status || {},
      agent_usage: data.agent_usage || {},
      saved_at: Date.now(),
    };
    const key = feedSnapKey(sid);
    const text = JSON.stringify(snap);
    try {
      localStorage.setItem(key, text);
    } catch {
      purgeFeedSnapshots(); // 저장 공간이 찼으면 다른 세션 것을 비우고 한 번만 다시 쓴다
      localStorage.setItem(key, text);
    }
  } catch {
    // 저장하지 못해도 대화는 서버에서 받는다
  }
}

function hydrateFeedFromSnapshot(sid) {
  try {
    const raw = localStorage.getItem(feedSnapKey(sid));
    if (!raw) return false;
    const snap = JSON.parse(raw);
    if (!snap || !Array.isArray(snap.items) || !snap.items.length) return false;
    if (!(Date.now() - (snap.saved_at || 0) < FEED_SNAP_MAX_AGE_MS)) {
      dropFeedSnapshot(sid);
      return false;
    }
    feedHasMore = !!snap.has_more;
    feedOldestSeq = snap.oldest_seq ?? null;
    feedNewestSeq = null; // still do fresh paginated check on boot to catch clears/edits
    archivedSessionsCount = snap.archived_sessions_count || 0;
    renderFeed(snap);
    return true;
  } catch {
    return false;
  }
}

function ensureFeedLoadMoreNode() {
  if (!feedLoadMoreNode) {
    const wrap = document.createElement("div");
    wrap.className = "feed-load-more-wrap";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "feed-load-more-btn";
    btn.addEventListener("click", loadOlderMessages);
    wrap.appendChild(btn);
    feedLoadMoreNode = wrap;
  }
  const btn = feedLoadMoreNode.firstElementChild;
  if (btn) {
    btn.disabled = loadingOlderFeed;
    btn.textContent = loadingOlderFeed ? "이전 대화 불러오는 중…" : "↑ 이전 대화 더 보기";
  }
  return feedLoadMoreNode;
}

async function loadOlderMessages() {
  if (loadingOlderFeed || !feedHasMore || feedOldestSeq == null || !sessionToken) return;
  loadingOlderFeed = true;
  const epoch = feedEpoch;
  ensureFeedLoadMoreNode();
  const feed = $("#feed");
  const prevHeight = feed ? feed.scrollHeight : 0;
  const prevTop = feed ? feed.scrollTop : 0;
  try {
    const url =
      CONFIG.RELAY_URL +
      `/api/chat/feed?session_id=${encodeURIComponent(currentSessionId)}` +
      `&before_seq=${encodeURIComponent(feedOldestSeq)}` +
      `&limit=${FEED_PAGE_SIZE}&compact_html=1` +
      (showArchivedSessions ? "&include_archived=1" : "");
    const token = sessionToken;
    const resp = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (resp.status === 401) { sessionExpired(token); return; }
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    if (epoch !== feedEpoch) return;
    const older = data.items || [];
    feedHasMore = !!data.has_more;
    if (data.oldest_seq != null) {
      feedOldestSeq = feedOldestSeq == null ? data.oldest_seq : Math.min(feedOldestSeq, data.oldest_seq);
    }
    if (older.length) {
      const mergedMap = new Map();
      for (const it of [...older, ...lastItems]) mergedMap.set(it.id, it);
      const merged = Array.from(mergedMap.values()).sort((a, b) => (a.seq || 0) - (b.seq || 0));
      const mergedData = { ...data, items: merged, has_more: feedHasMore, oldest_seq: feedOldestSeq };
      renderFeed(mergedData, { preserveScroll: true });
      if (feed) {
        const deltaH = feed.scrollHeight - prevHeight;
        feed.scrollTop = prevTop + Math.max(0, deltaH);
      }
    }
  } catch (err) {
    setStatus("이전 대화 로드 실패: " + (err.message || err));
  } finally {
    loadingOlderFeed = false;
    if (feedHasMore) ensureFeedLoadMoreNode();
  }
}

// 워커는 비서마다 코딩 작업(저장소)과 격리 폴더 작업을 따로 하나씩 들고 있다. 그래서 칸마다 가장 최근 카드만 살아 있고,
// 예전 카드의 버튼이 새 요청을 승인해 버리지 않게 한다. 카드는 만료 없이 결정할 때까지 남는다.
// 워커가 붙이는 안내 줄(**로컬 작업 승인 대기** (`저장소`…)만 카드로 본다. 설명 글에 같은 말이 나와도 카드가 아니다.
// 카드에 작업 번호가 있으면 버튼이 그 번호를 함께 보내고, 워커는 번호가 다른 답을 실행하지 않는다.
const APPROVAL_BANNER_RE = /\*\*(로컬 작업 승인 대기|PR 올리기 대기|PR 머지 대기)\*\*\s*\(`([^`]+)`(?: · 작업 번호 `#([2-9a-hjkmnp-z]{5})`)?/g;
function approvalBanner(text) {
  const all = [...String(text || "").matchAll(APPROVAL_BANNER_RE)];
  const last = all[all.length - 1];
  return last ? { kind: last[1], scope: last[2], taskId: last[3] || "" } : null;
}
const LOCAL_TASK_SCOPE = "격리 작업 폴더";
// "승인 #k7q2m" → {words: "승인", taskId: "k7q2m"}. worker/approval_ids.py의 split_id와 같아야 한다.
function splitTaskId(text) {
  const body = String(text || "").trim();
  const m = body.length <= 120 && body.replace(/[\s)\]`*!.~?]+$/, "").match(/^([\s\S]*)#([2-9a-hjkmnp-z]{5})$/i);
  if (!m) return { words: body, taskId: "" };
  const words = m[1].replace(/[\s(\[`*]+$/, "").replace(/(?:작업 ?)?번호$/, "").replace(/[\s(\[`*]+$/, "");
  return words ? { words, taskId: m[2].toLowerCase() } : { words: body, taskId: "" };
}
function approvalSlot(item) {
  if (item.source !== "claude" && item.source !== "antigravity") return "";
  const banner = approvalBanner(item.reply);
  return banner ? `${item.source}:${banner.scope === LOCAL_TASK_SCOPE ? "local" : "repo"}` : "";
}
function computeLatestApprovals(items) {
  const latest = new Map();
  for (const it of items || []) {
    const slot = approvalSlot(it);
    if (slot) latest.set(slot, it);
  }
  return latest;
}

function approvalConfig(source, text) {
  const mention = source === "antigravity" ? "@Antigravity" : "@Claude";
  const banner = approvalBanner(text);
  if (!banner) return null;
  const { kind, scope, taskId } = banner;
  if (kind === "로컬 작업 승인 대기") {
    return {
      scope,
      taskId,
      title: "로컬 작업 승인",
      okLabel: "✓ 승인 · 바로 실행",
      okShort: "✓ 승인",
      okClass: "approval-btn-ok",
      okCmd: "승인",
      okToast: `${mention} 로컬 작업을 승인해 바로 실행을 요청했습니다`,
      noLabel: "거부",
      noCmd: "취소",
      noToast: `${mention} 대기 중인 작업을 취소했습니다`,
    };
  }
  if (kind === "PR 올리기 대기") {
    return {
      scope,
      taskId,
      title: "PR 올리기",
      okLabel: "🚀 PR 올리기",
      okClass: "approval-btn-pr",
      okCmd: "올려",
      okToast: `${mention} 변경 사항 커밋·푸시 및 PR 생성을 요청했습니다`,
      noLabel: "로컬 유지",
      noCmd: "유지",
      noToast: `${mention} 변경 사항을 로컬 브랜치에만 유지합니다`,
    };
  }
  return {
    scope,
    taskId,
    title: "PR 머지",
    okLabel: "✓ PR 머지",
    okClass: "approval-btn-ok",
    okCmd: "머지",
    okToast: `${mention} PR 머지 및 로컬 main 동기화를 요청했습니다`,
    noLabel: "나중에",
    noCmd: "유지",
    noToast: `${mention} PR은 열린 상태로 두겠습니다`,
  };
}

// 아래 말 목록은 worker/claude_bridge.py의 *_REPLY_RE, worker/local_task_runner.py의 APPROVAL_RE·CANCEL_RE와 같아야 한다.
const APPROVAL_CANCEL_WORDS = "취소(?:해|해줘|합니다)?|아니|아니요|중단(?:해)?|안\\s*할게|하지\\s*마|그만|cancel|no|n|stop|abort";
const APPROVAL_KEEP_WORDS = "유지(?:해|해줘)?|로컬\\s*유지|나중에|닫기|그냥\\s*둬|놔둬|keep|later";
const approvalWords = (...parts) => new RegExp(`^(?:${parts.join("|")})[!.~?\\s]*$`, "i");
const APPROVAL_ANSWER_RE = {
  local: approvalWords("승인|승인해|승인해줘|승인할게|진행|진행해|진행해줘|실행|실행해|실행해줘|허용|허용해|허용해줘|허용할게",
    "권한\\s*(?:줄게|줄게요|허용|허용해|허용해줘|허용할게|드릴게|드릴게요|줄\\s*테니\\s*(?:진행해|실행해|해줘)?)",
    "ok|okay|yes|approve|approved|allow|go|ㅇㅇ|응|좋아|해줘|그렇게\\s*해",
    "취소|취소해|취소해줘|중단|중지|그만|아니|안\\s*해|하지\\s*마|cancel|no|stop"),
  "승인": approvalWords("승인(?:해|해줘|합니다)?|진행(?:해|해줘|하세요|하자)?|실행(?:해|해줘)?|바로\\s*(?:실행|진행|해줘|고쳐줘)",
    "응|어|ㅇㅇ|ㅇㅋ|오케이|좋아|해줘|고쳐줘|수정해줘|ok|okay|yes|y|go|proceed|approve|approved|run", APPROVAL_CANCEL_WORDS),
  "올려": approvalWords("올려(?:줘|주세요)?|푸시(?:해|해줘)?|pr\\s*(?:올려|올려줘|올리기|생성|만들어|만들어줘)|push|pr",
    "(?:올리고|푸시하고|pr\\s*올리고)\\s*머지(?:해|해줘)?|push\\s*(?:and|&)\\s*merge", APPROVAL_KEEP_WORDS, APPROVAL_CANCEL_WORDS),
  "머지": approvalWords("머지(?:해|해줘|합니다)?|pr\\s*머지(?:해|해줘)?|병합(?:해|해줘)?|merge", APPROVAL_KEEP_WORDS, APPROVAL_CANCEL_WORDS),
};
const APPROVAL_LEAD_RE = /^\s*(?:@(?:클로드|자비스|claude|안티그래비티|안티|antigravity|전체|모두|all)\s*)+/i;
const APPROVAL_TO_RE = {
  claude: /@(?:claude|클로드|자비스|전체|모두|all)/i,
  antigravity: /@(?:antigravity|안티그래비티|안티|전체|모두|all)/i,
};
// 맥북이 꺼져 영상을 못 받거나(youtube_queue.OFFLINE) 답을 못 만들었으면(FAILED_NOTICE) 작업이 계속 기다릴 수 있다.
const APPROVAL_STILL_WAITING_RE = /^(?:유튜브 영상은 (?:비서실 주인의 맥북이|한 번에)|지시는 잘 받았어요\. 그런데 지금은 답을 만들지 못했어요)/;
const APPROVAL_SEND_GRACE_MS = 15000;
const approvalSent = new Map();  // 카드 id → 방금 누른 답 {label, at}. 대화에 그 답이 보이면 대화를 따른다.
const isoMs = (iso) => Date.parse(iso || "") || 0;

// "waiting"(버튼 보임) · "sent"(답을 전달하는 중) · "done"(워커가 답을 받음).
// 워커가 받았다는 근거가 없으면 waiting이다. 잘못 사라지는 것보다 한 번 더 보이는 편이 낫다.
// unsure는 답을 보냈지만 워커가 받았는지 대화만으로는 알 수 없다는 표시다.
function approvalState(card, cfg, items) {
  const src = card.source;
  const cardAt = isoMs(card.replied_at || card.created_at);
  const re = APPROVAL_ANSWER_RE[cfg.scope === LOCAL_TASK_SCOPE ? "local" : cfg.okCmd];
  const toSource = (it) => {
    const msg = String(it.message || "");
    return APPROVAL_TO_RE[src].test(msg) || (!msg.trim().startsWith("@") && it.target === src);
  };
  const owner = items.filter((it) => it.source === "web" && isoMs(it.created_at) > cardAt && toSource(it));
  const sentNow = approvalSent.get(card.id);
  const freshTurn = (it) => items.find((r) => r.source === src
    && isoMs(r.created_at) >= isoMs(it.created_at) && isoMs(r.created_at) - isoMs(it.created_at) <= 2000);
  const isLocal = cfg.scope === LOCAL_TASK_SCOPE;
  let state = { kind: "waiting", label: "", unsure: false };
  for (const it of owner) {
    const { words, taskId } = splitTaskId(String(it.message || "").trim().replace(APPROVAL_LEAD_RE, ""));
    if (taskId && taskId !== cfg.taskId) continue; // 다른 카드에 한 답
    // 답글이나 첨부가 붙으면 워커에는 글이 더 붙어서 가므로 승인으로 인정되지 않는다.
    if (!re.test(words) || it.reply_to || it.reply_quote || (it.attachments || []).length) continue;
    const at = isoMs(it.created_at);
    if (sentNow && at >= sentNow.feedAt) approvalSent.delete(card.id);
    // 그때 코딩 작업이 기다리고 있었다면 번호 없는 답은 코딩 작업의 것이다.
    if (isLocal && !taskId && repoWaitingAt(src, at, items)) continue;
    // 릴레이는 답과 동시에 그 비서의 차례를 만든다. 없으면 앞선 차례에 합쳐져 승인으로 인정되지 않은 것이다.
    const turn = freshTurn(it);
    if (!turn) { state = { kind: "waiting", label: "", unsure: true }; continue; }
    const reply = String(turn.reply || "").trim();
    if (turn.status === "pending" && !reply) { state = { kind: "sent", label: words, unsure: true }; continue; }
    // 답이 오기 전에 보낸 다른 말이 자기 차례를 못 얻었으면 승인과 한 덩어리로 전달됐을 수 있다.
    const merged = owner.some((o) => o !== it && isoMs(o.created_at) > at
      && isoMs(o.created_at) < isoMs(turn.replied_at) && !freshTurn(o));
    if (merged || turn.passed || turn.cancelled || !reply || APPROVAL_STILL_WAITING_RE.test(reply)) {
      state = { kind: "waiting", label: "", unsure: true };
      continue;
    }
    return { kind: "done", label: words, at };
  }
  const press = approvalSent.get(card.id);
  if (press && Date.now() - press.at < APPROVAL_SEND_GRACE_MS) return { kind: "sent", label: press.label, unsure: true };
  return state;
}

function repoWaitingAt(source, at, items) {
  const before = items.filter((it) => approvalSlot(it) === `${source}:repo` && isoMs(it.replied_at || it.created_at) < at);
  const card = before[before.length - 1];
  if (!card) return false;
  const state = approvalState(card, approvalConfig(source, card.reply), items);
  return state.kind !== "done" || state.at >= at;
}

// 카드마다 지금 보여 줄 상태. 코딩 작업이 기다리는 동안 짧은 답은 코딩 작업이 먼저 받으므로
// 같은 비서의 격리 폴더 카드는 "blocked"로 잠근다(다른 요청을 승인하는 일 방지). 번호가 있는 카드는 섞이지 않으므로 잠그지 않는다.
let approvalViews = new Map();
function computeApprovalViews(items) {
  const views = new Map();
  const latest = computeLatestApprovals(items);
  for (const [slot, card] of latest) {
    const cfg = approvalConfig(card.source, card.reply);
    views.set(card.id, { item: card, cfg, slot, ...approvalState(card, cfg, items) });
  }
  for (const view of views.values()) {
    if (!view.slot.endsWith(":local") || view.kind !== "waiting") continue;
    const repo = latest.get(`${view.item.source}:repo`);
    const repoView = repo && views.get(repo.id);
    // 옛 대화를 다 받기 전에는 더 오래된 코딩 작업이 기다리는지 모르므로 잠가 둔다.
    const numbered = !!view.cfg.taskId;
    if (!repoView && !numbered && feedHasMore && approvalHistoryState !== "ready") { view.kind = "checking"; continue; }
    if (!repoView || repoView.kind === "done") continue;
    if (!numbered) view.kind = "blocked";
    // 코딩 작업이 이미 처리됐을지도 모르면, 그 버튼이 격리 폴더 작업을 승인해 버릴 수 있어 둘 다 잠근다.
    if (repoView.kind === "waiting" && repoView.unsure) {
      if (!repoView.cfg.taskId) repoView.kind = "unclear";
      if (!numbered) view.kind = "unclear";
    }
  }
  // 비서가 앞선 답을 처리하는 동안 또 누르면 두 답이 한 덩어리로 전달돼 둘 다 놓친다. 끝날 때까지 다른 카드를 잠근다.
  const busy = new Set([...views.values()].filter((v) => v.kind === "sent").map((v) => v.item.source));
  for (const view of views.values()) if (view.kind === "waiting" && busy.has(view.item.source)) view.kind = "busy";
  return views;
}

// 처음 받는 50개보다 오래된 카드도 찾도록, 세션을 열 때 한 번 더 거슬러 받는다(대화창에는 그리지 않음).
// 잠긴 격리 폴더 카드가 있으면 끝까지 확인될 때까지 더 받는다.
const APPROVAL_HISTORY_SIZE = 300;
const APPROVAL_HISTORY_MAX_PAGES = 10;
let approvalHistory = [];
let approvalHistoryState = "idle"; // idle → loading → partial → ready(맨 처음 대화까지 다 확인함)
let approvalHistoryPages = 0;
let approvalHistoryCursor = null;
let approvalHistoryRun = 0;        // 비우기·세션 이동 전에 보낸 요청의 답은 버린다
function resetApprovalState() {
  approvalHistory = [];
  approvalHistoryState = "idle";
  approvalHistoryPages = 0;
  approvalHistoryCursor = null;
  approvalHistoryRun += 1;
  approvalSent.clear();
}
function approvalItems(items) {
  if (!approvalHistory.length) return items;
  const byId = new Map(approvalHistory.map((it) => [it.id, it]));
  for (const it of items) byId.set(it.id, it);
  return [...byId.values()].sort((a, b) => (a.seq || 0) - (b.seq || 0));
}
async function loadApprovalHistory() {
  if (!feedHasMore || feedOldestSeq == null || approvalHistoryState === "loading" || approvalHistoryState === "ready") return;
  const needMore = () => approvalHistoryPages === 0
    || (approvalHistoryPages < APPROVAL_HISTORY_MAX_PAGES && [...approvalViews.values()].some((v) => v.kind === "checking"));
  if (!needMore()) return;
  const run = approvalHistoryRun;
  approvalHistoryState = "loading";
  try {
    while (approvalHistoryState === "loading" && needMore()) {
      const qs = new URLSearchParams({
        session_id: currentSessionId, before_seq: String(approvalHistoryCursor ?? feedOldestSeq),
        limit: String(APPROVAL_HISTORY_SIZE), compact_html: "1",
      });
      const data = await api(`/api/chat/feed?${qs}`);
      if (run !== approvalHistoryRun) return;
      const page = data.items || [];
      approvalHistory = [...page, ...approvalHistory];
      approvalHistoryPages += 1;
      if (!data.has_more || !page.length || data.oldest_seq == null) approvalHistoryState = "ready";
      else approvalHistoryCursor = data.oldest_seq;
      renderApprovals();
    }
  } catch { /* 다음 갱신 때 이어서 받는다 */ } finally {
    if (run === approvalHistoryRun && approvalHistoryState === "loading") approvalHistoryState = "partial";
  }
}

function renderApprovals() {
  renderApprovalBar(lastItems);
  syncFeedNodes($("#feed"), lastItems);
}

const approvalSendingIds = new Set();

async function answerApproval(item, cfg, accept) {
  // 세션을 옮기는 사이 남아 있던 옛 버튼이 새 세션으로 승인을 보내지 않게 한다.
  if (item.session_id && item.session_id !== currentSessionId) return;
  // 그사이 답했거나 더 새 요청이 온 카드는 보내지 않는다.
  if (computeApprovalViews(approvalItems(lastItems)).get(item.id)?.kind !== "waiting") { renderApprovals(); return; }
  if (approvalSendingIds.has(item.id)) return;
  const epoch = feedEpoch;
  approvalSendingIds.add(item.id);
  syncApprovalButtons();
  const label = (accept ? cfg.okLabel : cfg.noLabel).replace(/^[^\p{L}\p{N}]+/u, "");
  const feedAt = Math.max(0, ...lastItems.map((it) => isoMs(it.created_at))) + 1;
  try {
    const command = (accept ? cfg.okCmd : cfg.noCmd) + (cfg.taskId ? ` #${cfg.taskId}` : "");
    const ok = await sendQuickBridgeAction(item.source, command, accept ? cfg.okToast : cfg.noToast);
    if (ok) {
      approvalSent.set(item.id, { label, at: Date.now(), feedAt });
      setTimeout(() => { if (epoch === feedEpoch) renderApprovals(); }, APPROVAL_SEND_GRACE_MS + 100);
    }
  } finally {
    approvalSendingIds.delete(item.id);
    if (epoch === feedEpoch) renderApprovals();
    syncApprovalButtons();
  }
}

function approvalButtons(item, cfg, short = false) {
  const make = (cls, label, accept) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = cls;
    btn.textContent = label;
    btn.dataset.approvalId = String(item.id);
    btn.disabled = approvalSendingIds.has(item.id);
    btn.addEventListener("click", () => answerApproval(item, cfg, accept));
    return btn;
  };
  return [make(cfg.okClass, (short && cfg.okShort) || cfg.okLabel, true), make("approval-btn-cancel", cfg.noLabel, false)];
}

function syncApprovalButtons() {
  const busy = new Set([...approvalSendingIds].map(String));
  document.querySelectorAll("[data-approval-id]").forEach((b) => { b.disabled = busy.has(b.dataset.approvalId); });
}

// 대화를 올려 보지 않아도 답할 수 있게, 기다리는 승인 요청을 입력창 위에 모아 둔다.
const APPROVAL_UNCLEAR_TEXT = "앞선 답이 전달됐는지 확실하지 않아요. 다시 요청해 주세요";
let approvalBarSig = "";
function renderApprovalBar(items) {
  const bar = $("#approval-bar");
  if (!bar) return;
  approvalViews = computeApprovalViews(approvalItems(items));
  const waiting = [...approvalViews.values()].filter((v) => v.kind === "waiting" || v.kind === "unclear");
  const sig = JSON.stringify(waiting.map(({ item, cfg, kind }) => [currentSessionId, item.id, cfg.okCmd, kind]));
  if (sig === approvalBarSig) return;
  approvalBarSig = sig;
  bar.textContent = "";
  for (const { item, cfg, kind } of waiting) {
    const row = document.createElement("div");
    row.className = "approval-bar-row";
    const info = document.createElement("button");
    info.type = "button";
    info.className = "approval-bar-info";
    info.title = "요청 내용 보기";
    const title = document.createElement("strong");
    title.textContent = `${NAMES[item.source] || item.source} · ${cfg.title}`;
    info.appendChild(title);
    const sub = document.createElement("span");
    sub.textContent = kind === "unclear" ? `${cfg.scope} · ${APPROVAL_UNCLEAR_TEXT}` : cfg.scope;
    info.appendChild(sub);
    info.addEventListener("click", async () => {
      const find = () => [...feedNodes].find(([k]) => k.startsWith("item:") && k.endsWith(`:${item.id}`))?.[1].node;
      for (let i = 0; i < 8 && !find() && feedHasMore; i++) await loadOlderMessages();
      const node = find();
      if (!node) return;
      feedPinned = false;
      (node.querySelector(".approval-action-row") || node).scrollIntoView({ behavior: "smooth", block: "center" });
    });
    const acts = document.createElement("div");
    acts.className = "approval-bar-actions";
    if (kind === "waiting") acts.append(...approvalButtons(item, cfg, true));
    row.append(info, acts);
    bar.appendChild(row);
  }
  bar.hidden = !waiting.length;
}

function syncFeedNodes(feed, items) {
  approvalViews = computeApprovalViews(approvalItems(items));
  const wanted = [];
  const used = new Set();
  if (feedHasMore) {
    wanted.push(ensureFeedLoadMoreNode());
  }
  let lastDayKey = "";
  let addedNewNode = false;
  let newestAgentNode = null;
  let matchedOptimistic = false;
  items.forEach((item, idx) => {
    const refIso = item.replied_at || item.created_at;
    const dayKey = fmtDayKey(refIso);
    if (dayKey && dayKey !== lastDayKey) {
      lastDayKey = dayKey;
      const key = `day:${dayKey}`;
      let entry = feedNodes.get(key);
      if (!entry) { entry = { sig: "", node: dateDivider(refIso) }; feedNodes.set(key, entry); }
      used.add(key);
      wanted.push(entry.node);
    }
    const key = `item:${item.kind || ""}:${item.id ?? `i${idx}`}`;
    const original = item.reply_to ? itemsById.get(item.reply_to) : null;
    const sig = JSON.stringify(item) + (original && !item.reply_quote
      ? "|" + (original.message || original.reply || "") : "")
      + (approvalViews.has(item.id)
        ? `|approval:${approvalViews.get(item.id).kind}:${approvalViews.get(item.id).label}` : "");
    let entry = feedNodes.get(key);
    const isNew = !entry;
    const wasPending = !!(entry && entry.wasPending);
    const isPendingNow = item.source !== "web" && item.status === "pending" && !item.reply && !(item.attachments || []).length;
    if (!entry || entry.sig !== sig) {
      const node = feedItemNode(item);
      if (node && feedHydrated && (isNew || (wasPending && !isPendingNow))) {
        const isSameAsOptimistic = (
          isNew &&
          item.source === "web" &&
          optimisticMessageText &&
          String(item.message || "").trim() === optimisticMessageText &&
          idx >= items.length - 4
        );
        if (isSameAsOptimistic) {
          matchedOptimistic = true;
        } else {
          markEnteringNode(node);
          addedNewNode = true;
          if (item.source !== "web" && !isPendingNow && !item.passed) {
            newestAgentNode = node;
          }
        }
      }
      entry = node ? { sig, node, wasPending: isPendingNow } : null;
      if (entry) feedNodes.set(key, entry); else feedNodes.delete(key);
    }
    if (!entry) return;
    used.add(key);
    wanted.push(entry.node);
  });
  if (matchedOptimistic || !sending) {
    optimisticNode = null;
    optimisticMessageText = "";
  } else if (optimisticNode) {
    wanted.push(optimisticNode);
  }
  for (const key of [...feedNodes.keys()]) {
    if (!used.has(key)) feedNodes.delete(key);
  }
  let cur = feed.firstChild;
  for (const node of wanted) {
    if (node === cur) { cur = cur.nextSibling; continue; }
    feed.insertBefore(node, cur);
  }
  while (cur) { const next = cur.nextSibling; cur.remove(); cur = next; }
  feedHydrated = true;
  return { addedNewNode, newestAgentNode };
}

let lastProgrammaticScrollAt = 0;
let lastFeedScrollTop = 0;
let lastFeedClientHeight = 0;
let lastFeedScrollHeight = 0;

function feedNearBottom(feed = $("#feed")) {
  return feed.scrollHeight - feed.scrollTop - feed.clientHeight < 120;
}

function updateScrollBottomBtn(feed = $("#feed")) {
  const btn = $("#scroll-bottom-btn");
  if (!btn || !feed) return;
  const hasOverflow = feed.scrollHeight - feed.clientHeight > 160;
  btn.hidden = feedPinned || !hasOverflow;
}

function scrollFeedToBottomIfPinned(force = false, smooth = false, focusNode = null) {
  if (force) feedPinned = true;
  if (!feedPinned) {
    updateScrollBottomBtn();
    return;
  }
  const feed = $("#feed");
  if (!feed) return;
  const useSmooth = smooth && !prefersReducedMotion();
  const snap = () => {
    if (!feedPinned) return;
    lastProgrammaticScrollAt = performance.now() + (useSmooth ? 280 : 0);
    let targetTop = feed.scrollHeight;
    let alignTopForTallReply = false;
    if (
      !force &&
      focusNode &&
      focusNode.parentNode === feed &&
      feed.clientHeight > 0 &&
      focusNode.offsetHeight > feed.clientHeight * 0.62
    ) {
      targetTop = Math.max(0, focusNode.offsetTop - 20);
      alignTopForTallReply = true;
    }
    if (useSmooth && typeof feed.scrollTo === "function") {
      feed.scrollTo({ top: targetTop, behavior: "smooth" });
    } else {
      feed.scrollTop = targetTop;
    }
    lastFeedScrollTop = alignTopForTallReply ? targetTop : feed.scrollTop;
    lastFeedClientHeight = feed.clientHeight;
    lastFeedScrollHeight = feed.scrollHeight;
    updateScrollBottomBtn(feed);
  };
  snap();
  if (!useSmooth) requestAnimationFrame(snap);
}

(() => {
  const feed = $("#feed");
  if (!feed) return;
  feed.addEventListener("scroll", () => {
    const now = performance.now();
    const resizedOrGrew = (
      feed.clientHeight !== lastFeedClientHeight ||
      feed.scrollHeight !== lastFeedScrollHeight
    );
    if (now - lastProgrammaticScrollAt < 240) {
      lastFeedScrollTop = feed.scrollTop;
      lastFeedClientHeight = feed.clientHeight;
      lastFeedScrollHeight = feed.scrollHeight;
      updateScrollBottomBtn(feed);
      return;
    }
    if (feedPinned && resizedOrGrew && feed.scrollTop >= lastFeedScrollTop - 4) {
      scrollFeedToBottomIfPinned();
      return;
    }
    if (feedNearBottom(feed)) {
      feedPinned = true;
    } else if (feed.scrollTop < lastFeedScrollTop - 6) {
      feedPinned = false;
    }
    lastFeedScrollTop = feed.scrollTop;
    lastFeedClientHeight = feed.clientHeight;
    lastFeedScrollHeight = feed.scrollHeight;
    updateScrollBottomBtn(feed);
  }, { passive: true });

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => {
      if (feedPinned) {
        scrollFeedToBottomIfPinned();
      } else {
        updateScrollBottomBtn(feed);
      }
    }).observe(feed);
  }

  const jumpBtn = $("#scroll-bottom-btn");
  if (jumpBtn) {
    jumpBtn.addEventListener("click", () => {
      scrollFeedToBottomIfPinned(true);
    });
  }
})();

// 비서 상태 배지: 설정에서 선택한 기본+추가 비서를 대화창 상단에 실시간 표시
const CORE_STATUS_AGENTS = ["muse", "gemini", "claude", "antigravity"];

function visibleStatusAgents(data) {
  const active = new Set();
  if (mode === "one-on-one" && oneOnOneTarget) {
    active.add(oneOnOneTarget);
  } else {
    const picked = selectedParticipants();
    (picked.length ? picked : CORE_STATUS_AGENTS).forEach((id) => active.add(id));
  }
  const items = (data && data.items) || [];
  for (const it of items) {
    if (it && it.status === "pending" && it.source && it.source !== "web") {
      active.add(it.source);
    }
  }
  return ALL_AGENT_ORDER.filter((id) => active.has(id));
}

function agentStatusSummary(name, data) {
  const status = (data && data.agent_status) || {};
  const items = (data && data.items) || [];
  const entry = status[name] || {};
  const busy = items.some((i) => i.source === name && i.status === "pending");
  if (entry.status === "quota_exceeded") {
    let label = "한도 소진";
    const cd = fmtCountdown(entry.reset_at);
    if (cd) label += ` · ${cd}`;
    return { label, cls: "is-quota" };
  }
  if (busy) return { label: "응답 중", cls: "is-busy" };
  if (entry.status === "ok" || items.some((i) => i.source === name && i.status === "done")) {
    return { label: "연결됨", cls: "is-ok" };
  }
  return { label: "미연결", cls: "is-off" };
}

function isAgentConnected(name, data = lastStatusData) {
  const { cls } = agentStatusSummary(name, data);
  return cls === "is-ok" || cls === "is-busy";
}

function promptAgentConnectRequest(agentId) {
  const label = NAMES[agentId] || agentId;
  setStatus(`🔌 ${label} 모델이 현재 미연결 상태입니다. 먼저 연결해 주세요!`);
  openAgentConnect(agentId);
}

function insertAgentMention(name) {
  if (!isAgentConnected(name, lastStatusData)) {
    promptAgentConnectRequest(name);
    return;
  }
  const input = $("#input");
  if (!input) return;
  const item = MENTION_ITEMS.find((m) => m.id === name);
  const tag = item ? item.insert : `@${NAMES[name] || name} `;
  const cur = input.value;
  const prefix = cur && !/\s$/.test(cur) ? " " : "";
  input.value = cur + prefix + tag;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

function openAgentConnect(agentId) {
  const sel = $("#connect-agent-select");
  if (sel && agentId) {
    sel.value = agentId;
    applyDefaultConnectMethod(agentId);
  }
  renderAgentConnectPanel();
  selectSettingsPane("connect", { drill: isMobileSettingsWidth() });
  if (settingsDialog && !settingsDialog.open) settingsDialog.showModal();
  const sec = $("#agent-connect-section");
  if (sec) sec.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function fmtCountdown(resetAt) {
  if (!resetAt) return "";
  const t = new Date(resetAt).getTime();
  if (Number.isNaN(t)) return "";
  const diff = t - Date.now();
  if (diff <= 0) return "초기화 예정 시각 지남";
  const mins = Math.round(diff / 60000);
  if (mins < 60) return `약 ${mins}분 후 초기화`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `약 ${hours}시간 ${mins % 60}분 후 초기화`;
  return `약 ${Math.round(hours / 24)}일 후 초기화`;
}

const USAGE_WINDOW_LABELS = {
  five_hour: "5시간 한도",
  seven_day: "주간 한도",
  seven_day_opus: "주간 Opus 한도",
  seven_day_sonnet: "주간 Sonnet 한도",
  primary: "짧은 한도",
  secondary: "주간 한도",
  daily: "하루 한도",
  monthly: "이달 한도",
  other: "한도",
};

function fmtTokenCount(n) {
  const v = Number(n) || 0;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${Math.round(v / 1e3)}K`;
  return String(v);
}

// 모델 메뉴 옆 사용량: CLI가 알려 준 한도가 있으면 남은 %, 없으면 오늘 답한 횟수와 토큰.
function modelUsageInfo(name, data = lastStatusData) {
  const usage = ((data && data.agent_usage) || {})[name];
  const status = ((data && data.agent_status) || {})[name] || {};
  const limits = (usage && Array.isArray(usage.limits) ? usage.limits : [])
    .filter((l) => l && Number.isFinite(Number(l.used_percent)));
  if (limits.length) {
    const worst = limits.reduce((a, b) => (Number(b.used_percent) > Number(a.used_percent) ? b : a));
    const left = Math.max(0, Math.round(100 - Number(worst.used_percent)));
    const parts = [USAGE_WINDOW_LABELS[worst.window] || "한도"];
    const cd = fmtCountdown(worst.resets_at);
    if (cd) parts.push(cd);
    return { bar: left, text: left <= 0 ? "한도 소진" : `${left}% 남음`, sub: parts.join(" · "), low: left <= 15 };
  }
  if (status.status === "quota_exceeded") {
    return { bar: 0, text: "한도 소진", sub: fmtCountdown(status.reset_at) || "초기화 시각 모름", low: true };
  }
  const today = usage && usage.today;
  if (today) {
    // 보고가 있으면 아직 답하지 않은 날(0회)도 앱을 열자마자 줄을 보여 준다.
    const tokens = (Number(today.input_tokens) || 0) + (Number(today.output_tokens) || 0);
    return {
      bar: null,
      text: `오늘 ${Number(today.calls) || 0}회`,
      sub: tokens > 0 ? `오늘 토큰 ${fmtTokenCount(tokens)}` : "남은 한도는 알려 주지 않는 모델",
      low: false,
    };
  }
  return null;
}

function createModelUsage(info) {
  const box = document.createElement("span");
  box.className = "model-menu-usage" + (info.low ? " is-low" : "");
  const line = document.createElement("span");
  line.className = "model-menu-usage-line";
  const sub = document.createElement("span");
  sub.className = "model-menu-usage-sub";
  sub.textContent = info.sub;
  const val = document.createElement("span");
  val.className = "model-menu-usage-value";
  val.textContent = info.text;
  line.appendChild(sub);
  line.appendChild(val);
  box.appendChild(line);
  if (info.bar !== null) {
    const track = document.createElement("span");
    track.className = "model-menu-usage-track";
    track.setAttribute("role", "progressbar");
    track.setAttribute("aria-label", `남은 한도 ${info.bar}%`);
    track.setAttribute("aria-valuemin", "0");
    track.setAttribute("aria-valuemax", "100");
    track.setAttribute("aria-valuenow", String(info.bar));
    const fill = document.createElement("span");
    fill.className = "model-menu-usage-fill";
    fill.style.width = `${info.low && info.bar === 0 ? 100 : info.bar}%`;
    track.appendChild(fill);
    box.appendChild(track);
  }
  return box;
}

let modelMenuOpen = false;
let modelMenuDismissBound = false;

function closeModelMenu() {
  if (!modelMenuOpen) return;
  modelMenuOpen = false;
  const wrap = $("#agent-status-bar .model-menu-wrap");
  const pop = $("#agent-status-bar .model-menu-popover");
  const trig = $("#agent-status-bar .model-menu-trigger");
  if (wrap) wrap.classList.remove("is-open");
  if (pop) pop.hidden = true;
  if (trig) trig.setAttribute("aria-expanded", "false");
}

function renderAgentStatus(data) {
  if (data) lastStatusData = data;
  const bar = $("#agent-status-bar");
  if (!bar) return;
  if (!modelMenuDismissBound) {
    modelMenuDismissBound = true;
    document.addEventListener("click", (ev) => {
      if (!modelMenuOpen) return;
      if (!bar.contains(ev.target)) closeModelMenu();
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") closeModelMenu();
    });
  }
  const agents = visibleStatusAgents(lastStatusData);
  const connected = [];
  const offline = [];
  let anyBusy = false;
  for (const name of agents) {
    const summary = agentStatusSummary(name, lastStatusData);
    if (summary.cls === "is-busy") anyBusy = true;
    if (summary.cls === "is-ok" || summary.cls === "is-busy") {
      connected.push({ name, ...summary });
    } else {
      offline.push({ name, ...summary });
    }
  }

  bar.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.className = "model-menu-wrap" + (modelMenuOpen ? " is-open" : "");

  const trig = document.createElement("button");
  trig.type = "button";
  trig.className = "model-menu-trigger" + (anyBusy ? " is-busy" : "");
  trig.setAttribute("aria-haspopup", "menu");
  trig.setAttribute("aria-expanded", String(modelMenuOpen));
  trig.title = "연결된 모델 보기 · 클릭해서 @멘션 또는 연결 설정";

  const trigDot = document.createElement("span");
  trigDot.className = "agent-status-dot";
  if (anyBusy) trigDot.style.background = "var(--warning, #f59e0b)";
  else if (connected.length > 0) trigDot.style.background = "var(--success, #22c55e)";
  trig.appendChild(trigDot);

  const trigLabel = document.createElement("span");
  trigLabel.textContent = connected.length > 0 ? `모델 ${connected.length}` : "모델";
  trig.appendChild(trigLabel);

  const trigArrow = document.createElement("span");
  trigArrow.className = "model-menu-arrow";
  trigArrow.setAttribute("aria-hidden", "true");
  trigArrow.textContent = "›";
  trig.appendChild(trigArrow);

  const pop = document.createElement("div");
  pop.className = "model-menu-popover";
  pop.setAttribute("role", "menu");
  pop.hidden = !modelMenuOpen;

  const appendGroup = (title, list) => {
    if (!list.length) return;
    const sec = document.createElement("div");
    sec.className = "model-menu-section";
    sec.textContent = title;
    pop.appendChild(sec);
    for (const item of list) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `model-menu-item ${item.cls}`;
      btn.setAttribute("role", "menuitem");
      btn.appendChild(createAgentBadge(item.name, "agent-badge-xs"));
      const dot = document.createElement("span");
      dot.className = "agent-status-dot";
      if (item.cls === "is-ok") dot.style.background = "var(--success, #22c55e)";
      else if (item.cls === "is-busy") dot.style.background = "var(--warning, #f59e0b)";
      btn.appendChild(dot);
      const nm = document.createElement("span");
      nm.textContent = NAMES[item.name] || item.name;
      btn.appendChild(nm);
      const meta = document.createElement("span");
      meta.className = "model-menu-item-meta";
      meta.textContent = item.cls === "is-ok" ? "@멘션" : (item.cls === "is-off" ? "연결" : item.label);
      btn.appendChild(meta);
      let usageInfo = item.cls === "is-off" ? null : modelUsageInfo(item.name, lastStatusData);
      if (usageInfo && item.name === "muse") {
        // 뮤즈는 따로 한도가 없고, 실제로 답한 모델(via)의 한도를 같이 보여 준다.
        const via = (((lastStatusData && lastStatusData.agent_usage) || {}).muse || {}).via;
        const viaLabel = { claude: "Claude", gemini: "Gemini", antigravity: "Antigravity", gpt: "ChatGPT" }[via] || "";
        if (viaLabel) {
          usageInfo = { ...usageInfo, sub: usageInfo.bar === null ? `${viaLabel}로 답해요` : `${viaLabel} · ${usageInfo.sub}` };
        }
      }
      if (usageInfo) {
        btn.classList.add("has-usage");
        btn.appendChild(createModelUsage(usageInfo));
      }
      btn.addEventListener("click", () => {
        closeModelMenu();
        if (item.cls === "is-off") {
          promptAgentConnectRequest(item.name);
        } else {
          insertAgentMention(item.name);
        }
      });
      pop.appendChild(btn);
    }
  };

  appendGroup("연결된 모델", connected);
  appendGroup("미연결 모델", offline);
  if (!connected.length && !offline.length) {
    const empty = document.createElement("div");
    empty.className = "model-menu-section";
    empty.textContent = "표시할 모델 없음";
    pop.appendChild(empty);
  }

  trig.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (typeof closeCodingMenu === "function") closeCodingMenu();
    modelMenuOpen = !modelMenuOpen;
    wrap.classList.toggle("is-open", modelMenuOpen);
    pop.hidden = !modelMenuOpen;
    trig.setAttribute("aria-expanded", String(modelMenuOpen));
  });

  wrap.appendChild(trig);
  wrap.appendChild(pop);
  bar.appendChild(wrap);
  bar.hidden = false;

  const notice = $("#operator-notice");
  if (notice) {
    notice.textContent = (lastStatusData && lastStatusData.operator_notice) || "";
    notice.hidden = !(lastStatusData && lastStatusData.operator_notice);
  }
  renderAgentConnectPanel();
}

function renderFeed(data, opts = {}) {
  const items = data.items || [];
  if (typeof data.archived_sessions_count === "number") {
    archivedSessionsCount = data.archived_sessions_count;
  }
  renderAgentStatus(data);
  lastItems = items;
  itemsById = new Map(items.map((i) => [i.id, i]));
  renderSessions(data.sessions || []);
  remoteSession = data.active_session || null;
  renderSessionMoveBar();
  renderBriefing(data);
  renderConclusion(data);
  renderAgendas(data.agendas || []);
  if (Array.isArray(data.deleted_artifacts)) {
    serverDeletedArtifactIds.clear();
    for (const id of data.deleted_artifacts) serverDeletedArtifactIds.add(String(id));
  }
  renderActivityTray(items);
  renderApprovalBar(items);
  renderWorkspace(items);
  const feed = $("#feed");
  const { addedNewNode, newestAgentNode } = syncFeedNodes(feed, items);
  // 대화가 하나도 없으면 빈 화면 가운데에 첫 질문을 띄운다
  feed.classList.toggle("is-empty", !feed.firstChild);

  const active = data.active_meetings || [];
  activeMeetingId = active.length ? active[active.length - 1].meeting_id : null;
  $("#turn-row").hidden = !activeMeetingId;
  $("#extend-btn").hidden = true;
  $("#end-btn").hidden = !activeMeetingId;
  if (active.length) {
    const m = active[active.length - 1];
    const names = (m.participants || []).map((p) => NAMES[p] || p).join(" · ");
    if (m.mode === "free") {
      const queue = (m.claim_queue || []).map((p) => `✋ ${NAMES[p] || p}`).join(" → ");
      const mentioned = (m.mentioned || []).map((p) => `@${NAMES[p] || p}`).join(" ");
      let state = queue ? `발언 큐: ${queue}` :
        (mentioned ? `${mentioned} 호출 대기 중` : "대기 중");
      setStatus(`💬 자유 토론 (${names}) — ${state}`);
    } else {
      setStatus(`🤝 순서제 회의 (${names}) — 다음 답변을 기다려요`);
    }
  } else {
    setStatus("");
  }
  if (!opts.preserveScroll) {
    scrollFeedToBottomIfPinned(false, addedNewNode, newestAgentNode);
  }
}

// 읽음 처리: 같은 항목을 5초마다 다시 보내지 않고, 실패하면 다음에 다시 보낸다
function ackItems(items) {
  const ids = items
    .filter((i) => !i.acked && i.status === "done" && !ackSent.has(i.id))
    .map((i) => i.id);
  if (!ids.length) return;
  ids.forEach((id) => ackSent.add(id));
  api("/api/chat/ack", { method: "POST", body: JSON.stringify({ ids }) })
    .catch(() => ids.forEach((id) => ackSent.delete(id)));
}

const WEEKDAYS_KO = ["일", "월", "화", "수", "목", "금", "토"];

function fmtDayKey(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function fmtShortTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function dateDivider(iso) {
  const d = new Date(iso);
  const el = document.createElement("div");
  el.className = "date-divider";
  const span = document.createElement("span");
  span.textContent = `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAYS_KO[d.getDay()]})`;
  el.appendChild(span);
  return el;
}

function buildTimeLabel(source, item, pending) {
  const createdShort = fmtShortTime(item.created_at);
  const repliedShort = fmtShortTime(item.replied_at);
  if (source === "web") {
    return {
      text: createdShort ? `보냄 ${createdShort}` : "",
      title: item.created_at ? `보낸 시각: ${fmtTime(item.created_at)}` : "",
    };
  }
  if (pending) {
    return {
      text: createdShort ? `시작 ${createdShort}` : "",
      title: item.created_at ? `작업 시작(요청) 시각: ${fmtTime(item.created_at)}` : "",
    };
  }
  if (createdShort && repliedShort && createdShort !== repliedShort) {
    return {
      text: `시작 ${createdShort} → 완료 ${repliedShort}`,
      title: `작업 시작: ${fmtTime(item.created_at)} / 완료: ${fmtTime(item.replied_at)}`,
    };
  }
  const doneIso = item.replied_at || item.created_at;
  const doneShort = repliedShort || createdShort;
  return {
    text: doneShort,
    title: doneIso ? `시각: ${fmtTime(doneIso)}` : "",
  };
}

function quoteBlock(item) {
  const quote = item.reply_quote ||
    (item.reply_to ? (() => {
      const original = itemsById.get(item.reply_to);
      if (!original) return null;
      const text = original.source === "web" ? original.message
        : (original.reply || "");
      return { name: NAMES[original.source], text: snippet(text, 120) };
    })() : null);
  if (!quote) return null;
  const el = document.createElement("div");
  el.className = "reply-quote";
  const who = document.createElement("strong");
  who.textContent = `↩ ${quote.name}에게 답글`;
  const body = document.createElement("span");
  body.textContent = quote.text;
  el.append(who, body);
  return el;
}

function replyButton(item, name, text) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "reply-btn";
  btn.textContent = "↩ 답글";
  btn.addEventListener("click", () => setReplyTarget(item.id, name, text));
  return btn;
}

function setReplyTarget(id, name, text) {
  replyTarget = { id, name, text: snippet(text, 80) };
  $("#reply-bar-text").textContent = `↩ ${name}: ${replyTarget.text}`;
  $("#reply-bar").hidden = false;
  $("#input").focus();
}

function clearReplyTarget() {
  replyTarget = null;
  $("#reply-bar").hidden = true;
  $("#reply-bar-text").textContent = "";
}

$("#reply-cancel").addEventListener("click", clearReplyTarget);

function bubble(source, text, item, pending = false) {
  const wrap = document.createElement("div");
  wrap.className = `msg ${source}`;
  const inner = document.createElement("div");
  const meta = document.createElement("div");
  meta.className = "meta";
  const nameEl = document.createElement("span");
  nameEl.className = "agent-name";
  if (source !== "web") {
    nameEl.appendChild(createAgentBadge(source, "agent-badge-sm"));
  }
  const labelSpan = document.createElement("span");
  labelSpan.textContent = NAMES[source] || source;
  nameEl.appendChild(labelSpan);
  meta.appendChild(nameEl);
  const timeInfo = buildTimeLabel(source, item, pending);
  if (timeInfo.text) {
    const tEl = document.createElement("time");
    tEl.className = "msg-time";
    tEl.textContent = timeInfo.text;
    if (timeInfo.title) tEl.title = timeInfo.title;
    meta.appendChild(tEl);
  }
  if (!pending) meta.appendChild(replyButton(item, NAMES[source], text));
  const body = document.createElement("div");
  body.className = "bubble" + (pending ? " pending" : "");
  const quote = quoteBlock(item);
  if (quote) body.appendChild(quote);
  const itemArtifacts = extractWorkspaceArtifacts([item]).filter((a) => a.content != null);
  const cleanedText = itemArtifacts.length ? stripVisualBlocks(text) : text;
  const textEl = document.createElement("span");
  // 첨부만 보낸 메시지의 자리표시 문구는 숨긴다
  const showText = !(cleanedText === "(첨부 파일)" && (item.attachments || []).length);
  if (showText && cleanedText) {
    textEl.innerHTML = formatRichText(cleanedText);
    body.appendChild(textEl);
  } else if (!cleanedText && itemArtifacts.length) {
    const note = document.createElement("span");
    note.className = "visual-only-note";
    note.textContent = "시각화 결과물을 생성했습니다. 오른쪽 패널에서 확인하세요.";
    body.appendChild(note);
  }
  if (itemArtifacts.length) {
    const row = document.createElement("div");
    row.className = "inline-files-row";
    for (const art of itemArtifacts) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "inline-file-pill";
      btn.textContent = `미리보기 · ${art.name}`;
      btn.addEventListener("click", () => openWorkspaceArtifact(art.id));
      row.appendChild(btn);
    }
    body.appendChild(row);
  }
  if (!pending && (source === "claude" || source === "antigravity")) {
    const cfg = item ? approvalConfig(source, item.reply) : null;
    if (cfg) {
      const view = approvalViews.get(item.id);
      const row = document.createElement("div");
      row.className = "approval-action-row";
      if (view?.kind === "waiting") {
        row.append(...approvalButtons(item, cfg));
      } else {
        row.classList.add("approval-done");
        row.textContent = !view ? "더 새 승인 요청이 아래에 있어요"
          : view.kind === "busy" ? "이 비서가 앞선 답을 처리하고 있어요. 끝나면 버튼이 나와요"
          : view.kind === "blocked" ? "먼저 이 비서의 코딩 작업 요청에 답해 주세요"
          : view.kind === "checking" ? "이전 대화를 다 확인한 뒤에 버튼이 나와요"
          : view.kind === "unclear" ? APPROVAL_UNCLEAR_TEXT
          : view.kind === "sent" ? `${view.label} 전달 중…` : `✓ ${view.label} 보냄`;
      }
      body.appendChild(row);
    }
  }
  const attached = attachmentBlock(item);
  if (attached) body.appendChild(attached);
  inner.append(meta, body);
  wrap.appendChild(inner);
  return wrap;
}

function passBadge(source, item) {
  const wrap = document.createElement("div");
  wrap.className = "pass-line";
  const t = fmtShortTime(item?.replied_at || item?.created_at);
  wrap.textContent = t ? `${NAMES[source]} 패스 · ${t}` : `${NAMES[source]} 패스`;
  return wrap;
}

// 한글 뒤에는 \b(단어 경계)가 생기지 않아 "@뮤즈 " 같은 한글 멘션이 강조되지 않던 문제를
// 영문·숫자가 뒤따르지 않을 때만 끊는 방식으로 바꿨다.
function highlightMentions(text) {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return esc.replace(/@(전체|모두|all|뮤즈|피클|록비서|클릭|붓짱|버드|제미나이|클로드|챗지피티|안티그래비티|안티|muse|pickle|rok|click|butjjang|bird|gemini|claude|gpt|chatgpt|antigravity)(?![A-Za-z0-9_])/gi,
    '<mark class="mention">@$1</mark>');
}

const POLL_MS = 5000;
const POLL_SSE_MS = 20000;
const POLL_MAX_MS = 30000;
let lastFeedEtag = "";
let sseAbortCtrl = null;
let sseReconnectTimer = null;
let sseConnected = false;

function stopWebSSE() {
  sseConnected = false;
  clearTimeout(sseReconnectTimer);
  sseReconnectTimer = null;
  if (sseAbortCtrl) {
    try { sseAbortCtrl.abort(); } catch {}
    sseAbortCtrl = null;
  }
}

async function startWebSSE() {
  if (!sessionToken || document.hidden || sseAbortCtrl) return;
  const ctrl = new AbortController();
  sseAbortCtrl = ctrl;
  const token = sessionToken;
  let retryMs = 3000;
  try {
    const resp = await fetch(CONFIG.RELAY_URL + "/api/chat/events", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "text/event-stream",
      },
      signal: ctrl.signal,
    });
    if (resp.status === 401) { sessionExpired(token); return; }
    if (!resp.ok || !resp.body) {
      if (resp.status === 404) retryMs = 30000;
      throw new Error(`SSE ${resp.status}`);
    }
    sseConnected = true;
    const reader = resp.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    while (sessionToken && !ctrl.signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const raw of lines) {
        const line = raw.trim();
        if (line.startsWith("event: update")) {
          refreshFeed();
        }
      }
    }
  } catch {
    // 폴백 폴링이 동작하므로 조용히 재연결 예약
  } finally {
    if (sseAbortCtrl === ctrl) sseAbortCtrl = null;
    sseConnected = false;
    if (sessionToken && !document.hidden) {
      clearTimeout(sseReconnectTimer);
      sseReconnectTimer = setTimeout(startWebSSE, retryMs);
    }
  }
}

function schedulePoll() {
  clearTimeout(pollTimer);
  // 탭이 안 보이면 멈췄다가 다시 보일 때 바로 새로고침한다 (배터리·데이터·서버 부담 절약)
  if (!sessionToken || document.hidden) return;
  const base = sseConnected ? POLL_SSE_MS : POLL_MS;
  const delay = Math.min(POLL_MAX_MS, base * 2 ** pollFailures);
  pollTimer = setTimeout(refreshFeed, delay);
}

async function loadFeed() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
  const sid = currentSessionId;
  const epoch = feedEpoch;
  try {
    if (!feedHydrated && !lastItems.length) {
      hydrateFeedFromSnapshot(currentSessionId);
    }
    const headers = { Authorization: `Bearer ${sessionToken}` };
    if (lastFeedEtag) headers["If-None-Match"] = lastFeedEtag;
    const token = sessionToken;
    const useDelta = feedHydrated && feedNewestSeq != null;
    const qs = new URLSearchParams({
      session_id: currentSessionId,
      compact_html: "1",
    });
    if (useDelta) {
      qs.set("after_seq", String(feedNewestSeq));
    } else {
      qs.set("limit", String(FEED_PAGE_SIZE));
    }
    if (showArchivedSessions) qs.set("include_archived", "1");

    const resp = await fetch(
      CONFIG.RELAY_URL + `/api/chat/feed?${qs.toString()}`,
      { headers, signal: ctrl.signal }
    );
    if (resp.status === 401) { sessionExpired(token); return; }
    if (resp.status === 304) {
      if (pollFailures > 0) { pollFailures = 0; setStatus(""); }
      loadApprovalHistory();
      return;
    }
    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      throw new Error(errData.detail || `요청 실패 (${resp.status})`);
    }
    const etag = resp.headers.get("ETag") || "";
    const data = await resp.json();
    if (epoch !== feedEpoch) return;
    if (data.sessions?.length && !data.sessions.some((x) => x.id === sid)) {
      // 보던 세션이 지워졌거나 보관됐다. 기본 회의실도 지워졌을 수 있으므로 목록에 있는 첫 세션을 새로 받는다
      const next = data.sessions[0];
      const wasInUse = sid !== "default" || lastItems.length > 0 || !!$("#input").value.trim();
      dropFeedSnapshot(sid);
      selectSession(next.id);
      if (wasInUse) showToast(`보던 세션이 목록에서 없어져 '${next.title}'(으)로 옮겼어요.`);
      return;
    }

    // If screen was cleared on another device, reset delta cursor and do a clean page fetch
    const srvCleared = Number(data.cleared_before_seq || 0);
    if (useDelta && srvCleared > feedLastClearedBeforeSeq) {
      feedLastClearedBeforeSeq = srvCleared;
      resetApprovalState();
      lastItems = [];
      renderApprovals(); // 새로 받는 동안 비워진 옛 카드의 버튼이 남지 않게 한다
      feedNewestSeq = null;
      feedOldestSeq = null;
      feedHasMore = false;
      lastFeedEtag = "";
      lastFeedSig = "";
      return await loadFeed();
    }
    feedLastClearedBeforeSeq = srvCleared;

    if (etag) lastFeedEtag = etag;
    const wasFailing = pollFailures > 0;
    pollFailures = 0;
    if (data && data.local_exec && typeof syncLocalExecUI === "function") {
      syncLocalExecUI(data.local_exec);
    }
    if (data && (data.owner_name || data.owner_default_name) && typeof syncOwnerNicknameUI === "function") {
      syncOwnerNicknameUI(data);
    }

    let renderData = data;
    if (data.delta && useDelta) {
      const mergedMap = new Map(lastItems.map((it) => [it.id, it]));
      for (const it of (data.items || [])) {
        // 아직 불러오지 않은 옛 대화가 바뀐 것(첨부 삭제 등)은 끼워 넣지 않는다. "이전 대화 더 보기"로 받는다.
        if (it.acked && feedHasMore && !mergedMap.has(it.id) && (it.seq || 0) < (feedOldestSeq || 0)) continue;
        mergedMap.set(it.id, it);
      }
      const merged = Array.from(mergedMap.values()).sort((a, b) => (a.seq || 0) - (b.seq || 0));
      renderData = { ...data, items: merged, has_more: feedHasMore, oldest_seq: feedOldestSeq };
      if (data.newest_seq != null) {
        feedNewestSeq = Math.max(feedNewestSeq || 0, data.newest_seq);
      }
    } else {
      feedHasMore = !!data.has_more;
      feedOldestSeq = data.oldest_seq ?? null;
      feedNewestSeq = data.newest_seq ?? null;
    }

    const sig = etag || JSON.stringify(renderData.items);
    if (sig !== lastFeedSig || wasFailing) {
      lastFeedSig = sig;
      renderFeed(renderData);
      saveFeedSnapshot(sid, {
        ...renderData,
        has_more: feedHasMore,
        oldest_seq: feedOldestSeq,
        newest_seq: feedNewestSeq,
      });
    }
    ackItems(data.items || []);
    loadApprovalHistory();
  } catch (err) {
    if (err.message === "세션 만료") return;
    pollFailures = Math.min(pollFailures + 1, 3);
    const msg = err.name === "AbortError" ? "서버 응답이 늦어요" : err.message;
    setStatus("연결 확인 중… " + msg);
  } finally {
    clearTimeout(timer);
  }
}

// 요청이 겹치지 않게 한 번에 하나만 보낸다. 도중에 또 불리면 끝난 뒤 한 번 더 받는다.
async function refreshFeed() {
  if (!sessionToken) return;
  if (feedInFlight) { feedQueued = true; return feedInFlight; }
  clearTimeout(pollTimer);
  feedInFlight = loadFeed();
  try {
    await feedInFlight;
  } finally {
    feedInFlight = null;
    if (feedQueued && sessionToken) {
      feedQueued = false;
      refreshFeed();
    } else {
      schedulePoll();
    }
  }
}

document.addEventListener("visibilitychange", () => {
  if (!sessionToken) return;
  if (document.hidden) {
    clearTimeout(pollTimer);
    stopWebSSE();
  } else {
    startWebSSE();
    refreshFeed();
  }
});
window.addEventListener("online", () => {
  pollFailures = 0;
  startWebSSE();
  refreshFeed();
});

// ------------------------------------------------------------------ 첨부 파일

const ATTACH_LIMITS = { image: 10, video: 50, file: 20 }; // MB

function attachKind(file) {
  if (file.type.startsWith("image/")) return "image";
  if (file.type.startsWith("video/")) return "video";
  return "file";
}

function fmtSize(bytes) {
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + "MB";
  return Math.max(1, Math.round(bytes / 1024)) + "KB";
}

function attachmentBlock(item) {
  const list = item.attachments || [];
  if (!list.length) return null;
  const wrap = document.createElement("div");
  wrap.className = "attachments";
  for (const meta of list) {
    const url = CONFIG.RELAY_URL + meta.url;
    if (meta.kind === "image") {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "attach-image-btn";
      btn.title = `${meta.filename || "사진"} 크게 보기`;
      btn.setAttribute("aria-label", `${meta.filename || "사진"} 크게 보기`);
      const img = document.createElement("img");
      img.src = url;
      img.alt = meta.filename || "첨부 사진";
      img.loading = "lazy";
      img.decoding = "async";
      img.className = "attach-image";
      // 사진이 늦게 뜨며 높이가 늘어도 맨 아래를 보던 중이면 계속 맨 아래에 붙여 둔다
      img.addEventListener("load", scrollFeedToBottomIfPinned, { once: true });
      btn.addEventListener("click", () => {
        openImageViewer(img.currentSrc || url, meta.filename || "사진", url);
      });
      btn.appendChild(img);
      wrap.appendChild(btn);
    } else if (meta.kind === "video" || /\.(mp4|mov|m4v|webm|ogv)$/i.test(meta.filename || "")) {
      const video = document.createElement("video");
      video.src = url;
      video.controls = true;
      video.playsInline = true;
      video.preload = "metadata";
      video.className = "attach-video";
      video.addEventListener("loadedmetadata", scrollFeedToBottomIfPinned, { once: true });
      wrap.appendChild(video);
    } else if (meta.kind === "audio" || /\.(mp3|m4a|wav|ogg|aac|flac)$/i.test(meta.filename || "")) {
      const audio = document.createElement("audio");
      audio.src = url;
      audio.controls = true;
      audio.preload = "metadata";
      audio.className = "attach-audio";
      wrap.appendChild(audio);
    } else {
      const link = document.createElement("a");
      link.href = url;
      link.className = "attach-file";
      link.textContent = `📄 ${meta.filename} (${fmtSize(meta.size)}) 다운로드`;
      wrap.appendChild(link);
    }
  }
  return wrap;
}

function renderAttachBar() {
  const bar = $("#attach-bar");
  bar.innerHTML = "";
  bar.hidden = !pendingAttachments.length;
  for (const meta of pendingAttachments) {
    const chip = document.createElement("span");
    chip.className = "attach-chip";
    const icon = meta.kind === "image" ? "🖼️" : meta.kind === "video" ? "🎬" : "📄";
    chip.textContent = `${icon} ${meta.filename} (${fmtSize(meta.size)})`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "attach-remove";
    remove.textContent = "✕";
    remove.title = "첨부 취소";
    remove.addEventListener("click", () => {
      pendingAttachments = pendingAttachments.filter((m) => m.id !== meta.id);
      renderAttachBar();
    });
    chip.appendChild(remove);
    bar.appendChild(chip);
  }
}

const SEND_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="6 11 12 5 18 11"/></svg>';
const BUSY_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="7" stroke-dasharray="28" stroke-dashoffset="10"><animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.8s" repeatCount="indefinite"/></circle></svg>';

function updateSendState() {
  const btn = $("#send-btn");
  if (!btn) return;
  const busy = sending || uploadsInFlight > 0;
  btn.disabled = busy;
  const label = uploadsInFlight > 0 ? "업로드 중" : sending ? "보내는 중" : "보내기 (Enter)";
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.innerHTML = busy ? BUSY_ICON_SVG : SEND_ICON_SVG;
}

async function uploadFiles(files) {
  uploadsInFlight++;
  updateSendState();
  try {
    await uploadFilesInner(files);
  } finally {
    uploadsInFlight--;
    updateSendState();
  }
  $("#input").focus();
}

async function uploadFilesInner(files) {
  for (const file of files) {
    const kind = attachKind(file);
    const limit = ATTACH_LIMITS[kind];
    const label = kind === "image" ? "사진" : kind === "video" ? "영상" : "파일";
    if (file.size > limit * 1024 * 1024) {
      setStatus(`${label}은 ${limit}MB까지 올릴 수 있어요: ${file.name} (${fmtSize(file.size)})`);
      continue;
    }
    if (pendingAttachments.length >= 10) {
      setStatus("첨부는 메시지당 최대 10개까지예요.");
      break;
    }
    setStatus(`업로드 중… ${file.name}`);
    try {
      const token = sessionToken;
      const form = new FormData();
      form.append("file", file);
      const resp = await fetch(CONFIG.RELAY_URL + "/api/chat/upload", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      if (resp.status === 401) { sessionExpired(token); return; }
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.detail || `업로드 실패 (${resp.status})`);
      pendingAttachments.push(data.attachment);
      renderAttachBar();
      setStatus(`첨부 준비 완료: ${file.name}. 보내기를 누르면 함께 전송돼요.`);
    } catch (err) {
      setStatus(err.message);
    }
  }
}

$("#attach-btn").addEventListener("click", () => $("#file-input").click());
$("#file-input").addEventListener("change", (event) => {
  if (document.activeElement && document.activeElement !== document.body) {
    try { document.activeElement.blur(); } catch {}
  }
  scheduleViewportReset();
  uploadFiles([...event.target.files]);
  event.target.value = "";
});
$("#file-input").addEventListener("cancel", () => {
  scheduleViewportReset();
});

// 끌어다 놓기
const roomEl = $("#room");
roomEl.addEventListener("dragover", (event) => {
  event.preventDefault();
  roomEl.classList.add("dragging");
});
roomEl.addEventListener("dragleave", (event) => {
  if (!roomEl.contains(event.relatedTarget)) roomEl.classList.remove("dragging");
});
roomEl.addEventListener("drop", (event) => {
  event.preventDefault();
  roomEl.classList.remove("dragging");
  const files = [...(event.dataTransfer?.files || [])];
  if (files.length) uploadFiles(files);
});

// 붙여넣기 (스크린샷 등)
$("#input").addEventListener("paste", (event) => {
  const files = [...(event.clipboardData?.files || [])];
  if (files.length) {
    event.preventDefault();
    uploadFiles(files);
  }
});

// ------------------------------------------------------------------ 전송

$("#composer").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (sending) return;
  if (uploadsInFlight > 0) { setStatus("첨부 업로드가 끝나면 보낼 수 있어요."); return; }
  const input = $("#input");
  const rawMessage = input.value.trim();
  if (!rawMessage && !pendingAttachments.length) return;
  const message = typeof formatOutgoingCodingMessage === "function"
    ? formatOutgoingCodingMessage(rawMessage)
    : rawMessage;
  if (lastStatusData) {
    const lowerMsg = message.toLowerCase();
    const mentionedAgents = MENTION_ITEMS
      .filter((it) => it.id !== "all" && it.kw.some((k) => lowerMsg.includes(`@${k}`)))
      .map((it) => it.id);
    if (mentionedAgents.length > 0 && !mentionedAgents.some((id) => isAgentConnected(id, lastStatusData))) {
      promptAgentConnectRequest(mentionedAgents[0]);
      return;
    }
  }

  let payload;
  if (mode === "one-on-one") {
    payload = { message, participants: [oneOnOneTarget], meeting_turns: 1,
                target: oneOnOneTarget, agenda_id: selectedAgendaId };
  } else {
    const participants = selectedParticipants();
    if (!participants.length) { setStatus("참가 비서를 한 명 이상 선택하세요."); return; }
    payload = { message, participants, mode: discussionMode,
                meeting_turns: meetingTurns, target: null,
                mention_only: true,
                meeting_id: activeMeetingId,
                // 진행 중 회의 개입에는 안건을 새로 붙이지 않는다
                agenda_id: activeMeetingId ? null : selectedAgendaId };
  }
  payload.session_id = currentSessionId;
  if (replyTarget) payload.reply_to = replyTarget.id;
  if (pendingAttachments.length) {
    payload.attachments = pendingAttachments.map((m) => m.id);
  }

  input.value = "";
  input.style.height = "";
  const sendBtn = $("#send-btn");
  if (sendBtn && !prefersReducedMotion()) {
    sendBtn.classList.remove("is-launching");
    void sendBtn.offsetWidth;
    sendBtn.classList.add("is-launching");
    setTimeout(() => sendBtn.classList.remove("is-launching"), 360);
  }
  showOptimisticBubble(message || (pendingAttachments.length ? "(첨부 파일)" : ""));
  sending = true;
  updateSendState();
  paintActivityStatusLine();
  try {
    await api("/api/chat/send", { method: "POST", body: JSON.stringify(payload) });
    clearReplyTarget();
    pendingAttachments = [];
    renderAttachBar();
    if (payload.agenda_id) selectedAgendaId = null;
    feedPinned = true;  // 내가 보낸 말은 바로 보이게
    await refreshFeed();
  } catch (err) {
    clearOptimisticBubble();
    // 전송 중에 새로 입력한 글이 있으면 덮어쓰지 않는다
    if (!input.value) input.value = message;
    setStatus(err.message);
  } finally {
    sending = false;
    updateSendState();
    paintActivityStatusLine();
  }
});

// @ 멘션 자동완성 (방향키 이동, Enter/Tab 선택, Esc 닫기)
const MENTION_ITEMS = [
  { id: "all", label: "전체", sub: "뮤즈·Gemini·Claude·Antigravity", insert: "@전체 ", kw: ["전체", "모두", "all"] },
  { id: "muse", label: "뮤즈", sub: "기본", insert: "@뮤즈 ", kw: ["뮤즈", "졸리", "muse"] },
  { id: "gemini", label: "Gemini", sub: "기본", insert: "@Gemini ", kw: ["gemini", "제미나이"] },
  { id: "claude", label: "Claude", sub: "기본", insert: "@Claude ", kw: ["claude", "클로드", "자비스"] },
  { id: "antigravity", label: "Antigravity", sub: "기본", insert: "@Antigravity ", kw: ["antigravity", "안티그래비티", "안티"] },
  { id: "pickle", label: "피클", sub: "추가", insert: "@피클 ", kw: ["피클", "pickle"] },
  { id: "rok", label: "록비서", sub: "추가", insert: "@록비서 ", kw: ["록비서", "rok"] },
  { id: "click", label: "클릭", sub: "추가", insert: "@클릭 ", kw: ["클릭", "click"] },
  { id: "butjjang", label: "붓짱", sub: "추가", insert: "@붓짱 ", kw: ["붓짱", "butjjang"] },
  { id: "bird", label: "버드", sub: "추가", insert: "@버드 ", kw: ["버드", "bird"] },
  { id: "gpt", label: "ChatGPT", sub: "추가", insert: "@ChatGPT ", kw: ["chatgpt", "gpt", "챗지피티", "지피티", "openai"] },
];
let mentionMatches = [];
let mentionIdx = 0;
let mentionRange = null;

function closeMentionMenu() {
  mentionMatches = [];
  mentionRange = null;
  const menu = $("#mention-menu");
  if (menu) { menu.hidden = true; menu.innerHTML = ""; }
}

function connectedMentionAgentIds() {
  const connected = new Set();
  for (const it of MENTION_ITEMS) {
    if (it.id === "all") continue;
    if (isAgentConnected(it.id, lastStatusData)) connected.add(it.id);
  }
  return connected;
}

function applyMentionItem(item) {
  const input = $("#input");
  if (!input || !mentionRange) return;
  const connected = connectedMentionAgentIds();
  const isConn = item.id === "all" ? connected.size > 0 : connected.has(item.id);
  if (!isConn) {
    const val = input.value;
    input.value = val.slice(0, mentionRange.start) + val.slice(mentionRange.end);
    input.setSelectionRange(mentionRange.start, mentionRange.start);
    closeMentionMenu();
    if (item.id === "all") {
      setStatus("🔌 현재 연결된 모델이 없습니다. 먼저 비서를 연결해 주세요!");
      openAgentConnect("gpt");
    } else {
      promptAgentConnectRequest(item.id);
    }
    return;
  }
  const val = input.value;
  input.value = val.slice(0, mentionRange.start) + item.insert + val.slice(mentionRange.end);
  const pos = mentionRange.start + item.insert.length;
  input.setSelectionRange(pos, pos);
  closeMentionMenu();
  input.focus();
}

function renderMentionMenu() {
  const menu = $("#mention-menu");
  if (!menu) return;
  const connected = connectedMentionAgentIds();
  if (!mentionMatches.length) {
    if (mentionRange && connected.size === 0) {
      menu.innerHTML = "";
      const emptyBtn = document.createElement("button");
      emptyBtn.type = "button";
      emptyBtn.className = "mention-empty-connect";
      emptyBtn.textContent = "🔌 현재 연결된 모델이 없습니다 · 눌러서 비서 연결하기";
      emptyBtn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        const input = $("#input");
        if (input && mentionRange) {
          input.value = input.value.slice(0, mentionRange.start) + input.value.slice(mentionRange.end);
        }
        closeMentionMenu();
        setStatus("🔌 먼저 비서를 연결해 주세요!");
        openAgentConnect("gpt");
      });
      menu.appendChild(emptyBtn);
      menu.hidden = false;
      return;
    }
    closeMentionMenu();
    return;
  }
  mentionIdx = ((mentionIdx % mentionMatches.length) + mentionMatches.length) % mentionMatches.length;
  menu.innerHTML = "";
  mentionMatches.forEach((item, idx) => {
    const isConn = item.id === "all" ? connected.size > 0 : connected.has(item.id);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mention-opt" + (idx === mentionIdx ? " active" : "") + (isConn ? "" : " is-disconnected");
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", String(idx === mentionIdx));
    const dot = document.createElement("span");
    dot.className = "mention-dot " + (isConn ? "is-ok" : "is-off");
    dot.setAttribute("aria-hidden", "true");
    btn.appendChild(dot);
    const txt = document.createElement("span");
    txt.textContent = isConn ? `@${item.label}` : `@${item.label} (미연결 · 연결 요청)`;
    btn.appendChild(txt);
    btn.title = isConn ? item.sub : `${item.label} 미연결 — 선택 시 연결 설정을 엽니다`;
    btn.addEventListener("mousedown", (e) => { e.preventDefault(); applyMentionItem(item); });
    menu.appendChild(btn);
  });
  menu.hidden = false;
}

function updateMentionMenu() {
  const input = $("#input");
  const pos = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, pos);
  const m = before.match(/(?:^|\s)@([^\s@]*)$/);
  if (!m) { closeMentionMenu(); return; }
  const q = m[1].toLowerCase();
  const atPos = before.lastIndexOf("@");
  mentionRange = { start: atPos, end: pos };
  const connected = connectedMentionAgentIds();
  if (q) {
    mentionMatches = MENTION_ITEMS
      .filter((it) => it.kw.some((k) => k.includes(q)))
      .sort((a, b) => {
        const ac = a.id === "all" ? connected.size > 0 : connected.has(a.id);
        const bc = b.id === "all" ? connected.size > 0 : connected.has(b.id);
        return ac === bc ? 0 : (ac ? -1 : 1);
      });
  } else {
    const activeIds = new Set(visibleStatusAgents(lastStatusData));
    const connectedActive = MENTION_ITEMS.filter((it) => it.id !== "all" && activeIds.has(it.id) && connected.has(it.id));
    if (connectedActive.length > 0) {
      mentionMatches = [MENTION_ITEMS[0], ...connectedActive];
    } else {
      const anyConnected = MENTION_ITEMS.filter((it) => it.id !== "all" && connected.has(it.id));
      mentionMatches = anyConnected.length > 0 ? [MENTION_ITEMS[0], ...anyConnected] : [];
    }
  }
  mentionIdx = 0;
  renderMentionMenu();
}

$("#input").addEventListener("input", updateMentionMenu);

// Enter 전송 (멘션 메뉴 열림 시 방향키 이동·Enter/Tab 선택·Esc 닫기, 한글 조합 중 안전)
$("#input").addEventListener("keydown", (event) => {
  if (mentionMatches.length && !event.isComposing) {
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      event.preventDefault(); mentionIdx++; renderMentionMenu(); return;
    }
    if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      event.preventDefault(); mentionIdx--; renderMentionMenu(); return;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault(); applyMentionItem(mentionMatches[mentionIdx]); return;
    }
    if (event.key === "Escape") {
      event.preventDefault(); closeMentionMenu(); return;
    }
  }
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    closeMentionMenu();
    $("#composer").requestSubmit();
  }
});

// ------------------------------------------------------------------ 아침 브리핑 카드

const DECISION_WORDS = /결정|합의|확정|승인|하기로|채택/;
const TODO_WORDS = /일정|할 일|할일|마감|예정|오늘|내일|준비/;

function sameDay(iso, ref) {
  if (!iso) return false;
  const d = new Date(iso);
  return d.getFullYear() === ref.getFullYear() &&
         d.getMonth() === ref.getMonth() &&
         d.getDate() === ref.getDate();
}

function visibleMessages(items) {
  // 대표님 지시 + 비서 발언만 (패스·대기 제외)
  const msgs = [];
  for (const item of items) {
    if (item.kind === "summary" || item.kind === "conclusion") continue;
    if (item.source === "web") {
      msgs.push({ name: NAMES.web, at: item.created_at, text: item.message });
    } else if (item.reply) {
      msgs.push({ name: NAMES[item.source], at: item.replied_at, text: item.reply });
    }
  }
  return msgs;
}

function snippet(text, max = 90) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max) + "…" : flat;
}

function briefList(el, lines, emptyText) {
  el.innerHTML = "";
  if (!lines.length) {
    const span = document.createElement("span");
    span.className = "brief-empty";
    span.textContent = emptyText;
    el.appendChild(span);
    return;
  }
  const ul = document.createElement("ul");
  for (const line of lines) {
    const li = document.createElement("li");
    li.textContent = line;
    ul.appendChild(li);
  }
  el.appendChild(ul);
}

function renderBriefing(data) {
  const items = data.items || [];
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const msgs = visibleMessages(items);
  const todayMsgs = msgs.filter((m) => sameDay(m.at, today));

  // ① 오늘 일정·할 일: 오늘 메시지 중 일정·할 일 키워드 포함
  const todos = todayMsgs
    .filter((m) => TODO_WORDS.test(m.text))
    .slice(-3)
    .map((m) => `${m.name}: ${snippet(m.text)}`);
  briefList($("#brief-today"), todos, "없음");

  // ② 새 결정: 오늘 결정 키워드 포함 메시지. 없으면 '새 결정 없음' 배지
  const cardDecisions = (data.latest_conclusion &&
      sameDay(data.latest_conclusion.created_at, today))
    ? (data.latest_conclusion.decided || []).slice(-3)
    : [];
  const decisions = cardDecisions.length ? cardDecisions : todayMsgs
    .filter((m) => DECISION_WORDS.test(m.text))
    .slice(-3)
    .map((m) => `${m.name}: ${snippet(m.text)}`);
  const decEl = $("#brief-decisions");
  if (!decisions.length) {
    decEl.innerHTML = "";
    const badge = document.createElement("span");
    badge.className = "no-decision-badge";
    badge.textContent = "새 결정 없음";
    decEl.appendChild(badge);
  } else {
    briefList(decEl, decisions, "새 결정 없음");
  }

  // ③ 진행 중 회의·대기
  const active = data.active_meetings || [];
  const pendingCount = items.filter((i) => i.status === "pending").length;
  const activeLines = active.map((m) => {
    const names = m.participants.map((p) => NAMES[p]).join(" · ");
    const modeLabel = m.mode === "free" ? "자유 토론" : "순서제";
    return `${modeLabel} (${names}) — ${snippet(m.topic, 50)}`;
  });
  if (pendingCount) activeLines.push(`답변 대기 ${pendingCount}건`);
  briefList($("#brief-active"), activeLines, "없음");

  // ④ 어제 요약: 어제 요약 카드, 없으면 가장 최근 요약 카드
  const summaries = items.filter((i) => i.kind === "summary" && i.reply);
  const ySummary = summaries.filter((i) => sameDay(i.replied_at, yesterday)).pop();
  const latest = ySummary || summaries[summaries.length - 1];
  if (latest) {
    const firstLine = latest.reply.split("\n").map((l) => l.trim())
      .find((l) => l && !l.startsWith("#")) || latest.reply;
    const label = ySummary ? "" : `(${fmtTime(latest.replied_at).slice(0, 10)} 요약) `;
    briefList($("#brief-yesterday"), [label + snippet(firstLine, 140)], "없음");
  } else {
    briefList($("#brief-yesterday"), [], "없음");
  }
}

$("#briefing-toggle").addEventListener("click", () => {
  const grid = $("#briefing-grid");
  const collapsed = grid.hidden = !grid.hidden;
  $("#briefing-toggle").setAttribute("aria-expanded", String(!collapsed));
  $("#briefing-arrow").textContent = collapsed ? "▸" : "▾";
  sessionStorage.setItem("ai-office-briefing-collapsed", collapsed ? "1" : "0");
});

// 기본 접힘(대화창 최대 확보), 사용자가 펼친 적 있으면 그 선택 유지
if (sessionStorage.getItem("ai-office-briefing-collapsed") === "0") {
  $("#briefing-grid").hidden = false;
  $("#briefing-toggle").setAttribute("aria-expanded", "true");
  $("#briefing-arrow").textContent = "▾";
}

// ------------------------------------------------------------------ 기록 (저장·요약·비우기)

function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
         `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function stamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
         `-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function downloadMarkdown(filename, text) {
  const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function conversationMarkdown(items) {
  const lines = [`# AI 비서실 대화 기록`, ``, `저장 시각: ${fmtTime(new Date().toISOString())}`, ``];
  for (const item of items) {
    if (item.kind === "conclusion" && item.conclusion) {
      const c = item.conclusion;
      lines.push(`## 📌 결론 카드 (${fmtTime(item.created_at)})`, ``,
        `- 결정된 것: ${(c.decided || []).join(" / ") || "없음"}`,
        `- 보류된 것: ${(c.held || []).join(" / ") || "없음"}`,
        `- 담당자: ${Object.entries(c.owners || {}).map(([k, v]) => `${k}=${v}`).join(", ") || "없음"}`,
        `- 대표님 승인 필요: ${approvalText(c.approval_needed)}`, ``);
    } else if (item.kind === "summary") {
      if (item.reply) lines.push(`## 📝 대화 요약 (${fmtTime(item.replied_at)})`, ``, item.reply, ``);
    } else if (item.source === "web") {
      if (item.reply_quote) lines.push(`> ↩ ${item.reply_quote.name}: ${item.reply_quote.text}`, ``);
      lines.push(`**👑 대표님** (${fmtTime(item.created_at)})`, ``, item.message, ``);
      for (const m of item.attachments || []) {
        lines.push(`- 첨부: ${m.filename} (${m.kind}, ${fmtSize(m.size)}) ${CONFIG.RELAY_URL}${m.url}`, ``);
      }
    } else if (item.passed) {
      lines.push(`> ${NAMES[item.source]} 패스`, ``);
    } else if (item.reply || (item.attachments || []).length) {
      if (item.reply_quote) lines.push(`> ↩ ${item.reply_quote.name}: ${item.reply_quote.text}`, ``);
      lines.push(`**${AVATARS[item.source]} ${NAMES[item.source]}** (${fmtTime(item.replied_at)})`,
                 ``, item.reply || "", ``);
      for (const m of item.attachments || []) {
        lines.push(`- 첨부: ${m.filename} (${m.kind}, ${fmtSize(m.size)}) ${CONFIG.RELAY_URL}${m.url}`, ``);
      }
    }
  }
  return lines.join("\n");
}

function summaryCard(item) {
  const card = document.createElement("div");
  card.className = "summary-card";
  const title = document.createElement("div");
  title.className = "summary-title";
  title.textContent = item.reply
    ? `📝 대화 요약 · ${fmtTime(item.replied_at)}`
    : "📝 요약 준비 중… 뮤즈가 정리하고 있어요";
  card.appendChild(title);
  if (item.reply) {
    const body = document.createElement("div");
    body.className = "summary-body";
    body.textContent = item.reply;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tool";
    btn.textContent = "요약 파일 다운로드";
    btn.addEventListener("click", () =>
      downloadMarkdown(`ai-office-summary-${stamp()}.md`,
        `# AI 비서실 대화 요약\n\n${item.reply}\n`));
    card.append(body, btn,
      replyButton(item, "요약", item.reply.split("\n")[0] || "대화 요약"));
  }
  return card;
}

$("#save-btn").addEventListener("click", () => {
  if (!lastItems.length) { setStatus("저장할 대화가 없습니다."); return; }
  downloadMarkdown(`ai-office-${stamp()}.md`, conversationMarkdown(lastItems));
  setStatus("대화를 마크다운 파일로 저장했어요.");
});

$("#summarize-btn").addEventListener("click", async () => {
  try {
    const data = await api("/api/chat/summarize", { method: "POST", body: "{}" });
    setStatus(data.duplicate
      ? "이미 요약을 준비 중이에요."
      : "뮤즈에게 요약을 요청했어요. 잠시만 기다려주세요.");
    refreshFeed();
  } catch (err) { setStatus(err.message); }
});

$("#clear-btn").addEventListener("click", async () => {
  if (!confirm("화면을 비울까요? 원본은 서버에 그대로 보존되고, 화면에서만 숨겨집니다.\n비운 뒤 새 대화부터 다시 표시돼요.")) return;
  try {
    const data = await api(`/api/chat/clear?session_id=${encodeURIComponent(currentSessionId)}`, { method: "POST", body: "{}" });
    resetFeedState();
    dropFeedSnapshot(currentSessionId);
    clearReplyTarget();
    pendingAttachments = [];
    renderAttachBar();
    await refreshFeed();
    setStatus(`화면을 비웠어요. 이전 대화 ${data.hidden_items ?? 0}건은 서버에 보존돼 있습니다.`);
  } catch (err) { setStatus(err.message); }
});

// ------------------------------------------------------------------ 결론 카드

function approvalText(value) {
  if (value === true) return "필요";
  if (typeof value === "string" && value.trim()) return value;
  return "불필요";
}

function conclList(el, lines) {
  el.innerHTML = "";
  if (!lines.length) {
    const span = document.createElement("span");
    span.className = "brief-empty";
    span.textContent = "없음";
    el.appendChild(span);
    return;
  }
  const ul = document.createElement("ul");
  for (const line of lines) {
    const li = document.createElement("li");
    li.textContent = line;
    ul.appendChild(li);
  }
  el.appendChild(ul);
}

$("#conclusion-toggle").addEventListener("click", () => {
  conclusionExpanded = !conclusionExpanded;
  sessionStorage.setItem("ai-office-conclusion-expanded",
    conclusionExpanded ? "1" : "");
  renderConclusion({ latest_conclusion: lastConclusion, ended_meetings: lastEndedMeetings });
});

let lastConclusion = null;
let lastEndedMeetings = [];

function renderConclusion(data) {
  lastConclusion = data.latest_conclusion || null;
  lastEndedMeetings = data.ended_meetings || [];
  const card = data.latest_conclusion;
  const ended = data.ended_meetings || [];
  const lastEnded = ended[ended.length - 1];
  const missing = !!(lastEnded && lastEnded.conclusion_missing &&
    (!card || card.meeting_id !== lastEnded.meeting_id));
  const section = $("#conclusion");
  section.hidden = !card && !missing;
  // 기본 한 줄 접힘: 대화창을 좁히지 않게. 펼침 선택은 세션에 유지.
  $("#conclusion-grid").hidden = !card || !conclusionExpanded;
  $("#conclusion-toggle").setAttribute("aria-expanded",
    String(!!card && conclusionExpanded));
  $("#conclusion-arrow").textContent =
    card && conclusionExpanded ? "▾" : "▸";
  $("#conclusion-missing").hidden = !missing;
  if (!card) {
    $("#conclusion-approval").hidden = true;
    $("#conclusion-summary").textContent = "";
    $("#conclusion-meta").textContent = "";
    return;
  }
  const needApproval = card.approval_needed === true ||
    (typeof card.approval_needed === "string" && card.approval_needed.trim() !== "");
  $("#conclusion-approval").hidden = !needApproval;
  section.classList.toggle("needs-approval", needApproval);
  $("#conclusion-summary").textContent = conclusionExpanded ? "" :
    snippet((card.decided || [])[0] || (card.held || [])[0] || "", 60);
  $("#conclusion-meta").textContent =
    `${NAMES[card.source] || card.source} · ${fmtTime(card.created_at)}`;
  conclList($("#concl-decided"), card.decided || []);
  conclList($("#concl-held"), card.held || []);
  conclList($("#concl-owners"),
    Object.entries(card.owners || {}).map(([k, v]) => `${k} — ${v}`));
  const approvalEl = $("#concl-approval");
  approvalEl.innerHTML = "";
  const span = document.createElement("span");
  span.className = needApproval ? "approval-yes" : "brief-empty";
  span.textContent = approvalText(card.approval_needed);
  approvalEl.appendChild(span);
  updateInfoBadge();
}

function conclusionFeedCard(item) {
  const c = item.conclusion || {};
  const card = document.createElement("div");
  card.className = "conclusion-card";
  const title = document.createElement("div");
  title.className = "summary-title";
  title.textContent = `📌 결론 카드 · ${NAMES[item.source] || item.source} · ${fmtTime(item.created_at)}`;
  const body = document.createElement("div");
  body.className = "summary-body";
  body.textContent =
    `결정된 것: ${(c.decided || []).join(" / ") || "없음"}\n` +
    `보류된 것: ${(c.held || []).join(" / ") || "없음"}\n` +
    `담당자: ${Object.entries(c.owners || {}).map(([k, v]) => `${k}=${v}`).join(", ") || "없음"}\n` +
    `대표님 승인 필요: ${approvalText(c.approval_needed)}`;
  card.append(title, body,
    replyButton(item, "결론 카드",
      (c.decided || []).join(" / ") || "결론 카드"));
  return card;
}

// ------------------------------------------------------------------ 안건

const AGENDA_STATUS = { waiting: "대기", active: "진행", done: "완료" };
const AGENDA_NEXT = { waiting: "active", active: "done", done: "waiting" };

// 안건 접기: 기본 접힘(대화창 최대 확보), 사용자가 펼친 적 있으면 그 선택 유지
function setAgendaCollapsed(collapsed) {
  $("#agenda-body").hidden = collapsed;
  $("#agenda-toggle").setAttribute("aria-expanded", String(!collapsed));
  $("#agenda-arrow").textContent = collapsed ? "▸" : "▾";
}
$("#agenda-toggle").addEventListener("click", () => {
  const collapsed = !$("#agenda-body").hidden;
  setAgendaCollapsed(collapsed);
  localStorage.setItem("ai-office-agenda-collapsed", collapsed ? "1" : "0");
});
if (localStorage.getItem("ai-office-agenda-collapsed") === "1") {
  setAgendaCollapsed(true);
} else {
  setAgendaCollapsed(false);
}

function renderAgendas(agendas) {
  lastAgendas = agendas;
  if (selectedAgendaId &&
      !agendas.some((a) => a.id === selectedAgendaId && a.status !== "done")) {
    selectedAgendaId = null;
  }
  $("#agenda-count").textContent = agendas.length ? `${agendas.length}건` : "";
  const list = $("#agenda-list");
  list.innerHTML = "";
  if (!agendas.length) {
    const li = document.createElement("li");
    li.className = "agenda-empty";
    li.textContent = "등록된 안건이 없습니다. 아래에서 추가하세요.";
    list.appendChild(li);
  }
  for (const agenda of agendas) {
    const li = document.createElement("li");
    li.className = "agenda-item" +
      (agenda.id === selectedAgendaId ? " selected" : "");
    const badge = document.createElement("span");
    badge.className = `agenda-status ${agenda.status}`;
    badge.textContent = AGENDA_STATUS[agenda.status] || agenda.status;
    const title = document.createElement("span");
    title.className = "agenda-title";
    title.textContent = agenda.title;
    const pick = document.createElement("button");
    pick.type = "button";
    pick.className = "tool agenda-pick";
    pick.textContent = agenda.id === selectedAgendaId
      ? "선택됨 ✓" : "이 안건으로 회의";
    pick.disabled = agenda.status === "done";
    pick.addEventListener("click", () => {
      selectedAgendaId = agenda.id === selectedAgendaId ? null : agenda.id;
      renderAgendas(lastAgendas);
      if (selectedAgendaId) $("#input").focus();
    });
    const cycle = document.createElement("button");
    cycle.type = "button";
    cycle.className = "tool agenda-cycle";
    cycle.textContent = `${AGENDA_STATUS[AGENDA_NEXT[agenda.status]]}으로`;
    cycle.addEventListener("click", async () => {
      try {
        const data = await api("/api/chat/agenda/status", {
          method: "POST",
          body: JSON.stringify({ id: agenda.id,
                                 status: AGENDA_NEXT[agenda.status] }),
        });
        renderAgendas(data.agendas || []);
      } catch (err) { setStatus(err.message); }
    });
    li.append(badge, title, pick, cycle);
    list.appendChild(li);
  }
  const selected = agendas.find((a) => a.id === selectedAgendaId);
  const label = $("#agenda-selected");
  const banner = $("#agenda-selected-banner");
  if (label) {
    label.hidden = !selected;
    label.textContent = selected ? `선택한 안건: ${selected.title}` : "";
  }
  if (banner) banner.hidden = !selected;
  updateInfoBadge();
}

$("#agenda-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("#agenda-input");
  const title = input.value.trim();
  if (!title) return;
  try {
    const data = await api("/api/chat/agenda", {
      method: "POST", body: JSON.stringify({ title }),
    });
    input.value = "";
    renderAgendas(data.agendas || []);
    setStatus("안건을 추가했어요.");
  } catch (err) { setStatus(err.message); }
});


// ------------------------------------------------------------------ 세션 관리 · 활동 표시 · 워크스페이스



const isDesktopViewport = () => window.matchMedia("(min-width: 1080px)").matches;
let sessionsOpen = isDesktopViewport();
let workspaceOpen = isDesktopViewport();

function syncPaneVisibility() {
  const sEl = $("#session-sidebar");
  const wEl = $("#workspace-panel");
  if (sEl) sEl.hidden = !sessionsOpen;
  if (wEl) wEl.hidden = !workspaceOpen;
  $("#sessions-btn")?.setAttribute("aria-pressed", String(sessionsOpen));
  $("#workspace-btn")?.setAttribute("aria-pressed", String(workspaceOpen));
}
syncPaneVisibility();

$("#sessions-btn")?.addEventListener("click", () => {
  sessionsOpen = !sessionsOpen;
  if (!isDesktopViewport() && sessionsOpen) workspaceOpen = false;
  syncPaneVisibility();
});
$("#sessions-close-btn")?.addEventListener("click", () => {
  sessionsOpen = false;
  syncPaneVisibility();
});
$("#workspace-btn")?.addEventListener("click", () => {
  workspaceOpen = !workspaceOpen;
  if (!isDesktopViewport() && workspaceOpen) sessionsOpen = false;
  syncPaneVisibility();
});
$("#workspace-close-btn")?.addEventListener("click", () => {
  workspaceOpen = false;
  syncPaneVisibility();
});

function selectSession(sid) {
  currentSessionId = sid || "default";
  localStorage.setItem("ai-office-session-id", currentSessionId);
  resetFeedState();
  clearOptimisticBubble();
  selectedArtifactId = null;
  lastRenderedArtifactsKey = "";
  lastRenderedPreviewKey = "";
  hydrateFeedFromSnapshot(currentSessionId);
  if (!isDesktopViewport()) {
    sessionsOpen = false;
    syncPaneVisibility();
  }
  refreshFeed();
}

// 다른 기기에서 연 세션으로 옮겨 가라고 권한다. 쓰던 글이 엉뚱한 방에 가지 않게 자동으로 옮기지는 않는다.
const DEVICE_ID = (() => {
  const key = "ai-office-device-id";
  let id = localStorage.getItem(key) || "";
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) {
    id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    try { localStorage.setItem(key, id); } catch { /* 저장하지 못하면 이번에만 쓴다 */ }
  }
  return id;
})();
const DEVICE_PLATFORM = /iPhone|iPad/.test(navigator.userAgent) ? "iphone"
  : /Android/.test(navigator.userAgent) ? "android" : "web";
const DEVICE_NAMES = { mac: "맥 앱", iphone: "아이폰", android: "안드로이드", web: "웹앱" };
const SESSION_MOVE_SEEN_KEY = "ai-office-session-move-seen";
let remoteSession = null; // 서버가 알려 준, 마지막으로 연 세션 {session_id, device_id, platform, at}

function dismissSessionMove() {
  if (remoteSession) localStorage.setItem(SESSION_MOVE_SEEN_KEY, remoteSession.at);
  renderSessionMoveBar();
}

function renderSessionMoveBar() {
  const bar = $("#session-move-bar");
  if (!bar) return;
  const target = remoteSession
    && remoteSession.device_id !== DEVICE_ID
    && remoteSession.session_id !== currentSessionId
    && remoteSession.at !== localStorage.getItem(SESSION_MOVE_SEEN_KEY)
    && sessionsList.find((s) => s.id === remoteSession.session_id);
  bar.hidden = !target;
  if (target) {
    $("#session-move-text").textContent =
      `${DEVICE_NAMES[remoteSession.platform] || "다른 기기"}에서 '${target.title}' 세션을 열었어요`;
  }
}

$("#session-move-go")?.addEventListener("click", () => { if (remoteSession) openSession(remoteSession.session_id); });
$("#session-move-close")?.addEventListener("click", dismissSessionMove);

// 사용자가 직접 세션을 열 때. 다른 기기에도 알린다.
function openSession(sid) {
  dismissSessionMove();
  selectSession(sid);
  renderSessionMoveBar();
  api("/api/chat/sessions/activate", {
    method: "POST",
    body: JSON.stringify({ id: currentSessionId, device_id: DEVICE_ID, platform: DEVICE_PLATFORM }),
  }).catch(() => { /* 알리지 못해도 이 기기에서는 그대로 쓴다 */ });
}

$("#new-session-btn")?.addEventListener("click", async () => {
  try {
    const data = await api("/api/chat/sessions", {
      method: "POST",
      body: JSON.stringify({ title: "새 세션" }),
    });
    if (data?.session?.id) {
      renderSessions(data.sessions || []);
      openSession(data.session.id);
      showToast("새 세션을 만들었습니다.");
    }
  } catch (err) {
    const msg = String(err.message || "");
    setStatus(msg.includes("Not Found") || msg.includes("404")
      ? "릴레이 서버(Render)에 세션 API가 아직 배포되지 않았어요. Render에서 Deploy latest commit을 눌러주세요."
      : "세션 생성 실패: " + msg);
  }
});

function renderSessions(sessions) {
  if (!Array.isArray(sessions) || !sessions.length) {
    sessions = [{ id: "default", title: "기본 회의실", message_count: 0 }];
  }
  sessionsList = sessions;
  const pill = $("#active-session-pill");
  if (pill) {
    pill.textContent = sessions.find((s) => s.id === currentSessionId)?.title || "";
    pill.title = pill.textContent;
  }

  const list = $("#session-list");
  if (!list) return;
  list.innerHTML = "";
  for (const sess of sessions) {
    const li = document.createElement("li");
    li.className = "session-row" + (sess.id === currentSessionId ? " active" : "");

    const selBtn = document.createElement("button");
    selBtn.type = "button";
    selBtn.className = "session-select";
    const titleEl = document.createElement("span");
    titleEl.className = "session-title";
    titleEl.textContent = sess.title || "새 세션";
    const metaEl = document.createElement("span");
    metaEl.className = "session-meta";
    metaEl.textContent = `메시지 ${sess.message_count ?? 0}건`;
    selBtn.append(titleEl, metaEl);
    selBtn.addEventListener("click", () => openSession(sess.id));

    const actions = document.createElement("div");
    actions.className = "session-row-actions";

    const renBtn = document.createElement("button");
    renBtn.type = "button";
    renBtn.className = "session-act-btn";
    renBtn.title = "세션 이름 변경";
    renBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>';
    renBtn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const next = prompt("세션 이름을 입력하세요:", sess.title || "");
      if (!next || !next.trim() || next.trim() === sess.title) return;
      try {
        const res = await api("/api/chat/sessions/rename", {
          method: "POST",
          body: JSON.stringify({ id: sess.id, title: next.trim() }),
        });
        renderSessions(res.sessions || []);
        showToast("세션 이름을 변경했습니다.");
      } catch (err) {
        setStatus("이름 변경 실패: " + err.message);
      }
    });
    actions.appendChild(renBtn);

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "session-act-btn del";
    const isLast = sessions.length <= 1;
    delBtn.title = isLast ? "세션 비우기 · 초기화" : "세션 삭제";
    delBtn.setAttribute("aria-label", isLast ? `${sess.title} 초기화` : `${sess.title} 삭제`);
    delBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';
    delBtn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const q = isLast
        ? `마지막 세션 "${sess.title}"의 대화를 비우고 초기화할까요?`
        : `"${sess.title}" 세션을 삭제할까요?`;
      if (!confirm(q)) return;
      try {
        const res = await api("/api/chat/sessions/delete", {
          method: "POST",
          body: JSON.stringify({ id: sess.id }),
        });
        const nextList = res.sessions || [];
        dropFeedSnapshot(sess.id);
        const moved = currentSessionId === sess.id || !nextList.some((x) => x.id === currentSessionId);
        const nextId = moved ? (res.next_session_id || (nextList[0]?.id) || "default") : currentSessionId;
        if (moved) currentSessionId = nextId;
        lastFeedSig = "";
        lastFeedEtag = "";
        renderSessions(nextList);
        if (moved) selectSession(nextId); else refreshFeed();
        showToast(res.reset_only
          ? "마지막 세션의 대화를 비우고 초기화했습니다."
          : `'${sess.title}' 세션을 삭제했습니다.`);
      } catch (err) {
        const msg = String(err.message || "");
        setStatus(msg.includes("Not Found") || msg.includes("404")
          ? "릴레이 서버(Render)에 세션 API가 아직 배포되지 않았어요. Render에서 Deploy latest commit을 눌러주세요."
          : "세션 삭제 실패: " + msg);
      }
    });
    actions.appendChild(delBtn);

    li.append(selBtn, actions);
    list.appendChild(li);
  }
  if (archivedSessionsCount > 0 || showArchivedSessions) {
    const archLi = document.createElement("li");
    archLi.className = "session-archive-row";
    const archBtn = document.createElement("button");
    archBtn.type = "button";
    archBtn.className = "session-archive-toggle";
    archBtn.textContent = showArchivedSessions
      ? "보관된 세션 숨기기"
      : `📦 보관된 세션 ${archivedSessionsCount}개 보기`;
    archBtn.addEventListener("click", () => {
      showArchivedSessions = !showArchivedSessions;
      lastFeedEtag = "";
      lastFeedSig = "";
      refreshFeed();
    });
    archLi.appendChild(archBtn);
    list.appendChild(archLi);
  }
}

// ------------------------------------------------------------------ 실시간 작업 진행 1줄 상태바

let activityTimerId = null;
let activityPendingCache = [];
let activityAllPending = [];
let cancellingPending = false;

async function cancelPendingItems() {
  if (cancellingPending || !activityAllPending.length) return;
  cancellingPending = true;
  paintActivityStatusLine();
  const pendingCopy = [...activityAllPending];
  const ids = pendingCopy.map((i) => i.id).filter(Boolean);
  let ok = false;
  try {
    await api("/api/chat/cancel", {
      method: "POST",
      body: JSON.stringify({ ids, session_id: currentSessionId }),
    });
    ok = true;
  } catch (err) {
    const msg = String(err?.message || "");
    if (msg.includes("Not Found") || msg.includes("404")) {
      const mids = [...new Set(pendingCopy.map((i) => i.meeting_id).filter(Boolean))];
      for (const mid of mids) {
        try {
          await api("/api/chat/end", { method: "POST", body: JSON.stringify({ meeting_id: mid }) });
          ok = true;
        } catch {}
      }
    } else {
      setStatus("지시 중지 실패: " + msg);
    }
  } finally {
    cancellingPending = false;
  }
  if (ok) {
    showToast("대기 중인 지시를 즉시 중지했습니다");
    lastFeedSig = "";
    lastFeedEtag = "";
    refreshFeed();
  } else {
    paintActivityStatusLine();
  }
}

function activityPhaseLabel(item, elapsedSec) {
  const src = item.source || "";
  const msg = String(item.message || "").toLowerCase();
  const isSearch = msg.includes("검색") || msg.includes("조사") || msg.includes("찾") || msg.includes("자료");
  let stages;
  if (src === "gemini" || isSearch) stages = ["자료 검색 중", "핵심 내용 정리 중", "답변 다듬는 중"];
  else if (src === "claude") stages = ["요청 분석 중", "작업 처리 중", "답변 정리 중"];
  else if (src === "antigravity") stages = ["구조 파악 중", "기술 검토 · 작업 중", "결과 정리 중"];
  else if (src === "muse") stages = ["안건 확인 중", "역할 조율 중", "정리 작성 중"];
  else stages = ["내용 확인 중", "작업 진행 중", "답변 정리 중"];
  return stages[Math.min(stages.length - 1, Math.max(0, Math.floor(elapsedSec / 7)))];
}

function paintActivityStatusLine() {
  const tray = $("#activity-tray");
  if (!tray) return;
  const unique = activityPendingCache;
  if (!unique.length && !sending) {
    tray.hidden = true;
    tray.dataset.agentSig = "";
    if (activityTimerId) {
      clearInterval(activityTimerId);
      activityTimerId = null;
    }
    return;
  }

  const isDispatchingOnly = !unique.length && sending;
  const agentSig = isDispatchingOnly
    ? "__sending__"
    : unique.slice(0, 3).map((u) => u.source).join(",");

  if (tray.dataset.agentSig !== agentSig || !tray.querySelector(".activity-summary")) {
    tray.dataset.agentSig = agentSig;
    tray.innerHTML = "";

    const wave = document.createElement("span");
    wave.className = "activity-wave";
    wave.setAttribute("aria-hidden", "true");
    wave.innerHTML = "<span></span><span></span><span></span>";

    const avatars = document.createElement("span");
    avatars.className = "activity-avatars";
    if (!isDispatchingOnly) {
      for (const u of unique.slice(0, 3)) {
        avatars.appendChild(createAgentBadge(u.source, "agent-badge-xs"));
      }
    }

    const textEl = document.createElement("span");
    textEl.className = "activity-summary is-thinking";

    const timeEl = document.createElement("span");
    timeEl.className = "activity-elapsed";

    const stopBtn = document.createElement("button");
    stopBtn.type = "button";
    stopBtn.className = "activity-stop-btn";
    stopBtn.title = "무한 대기 중인 지시를 즉시 중지";
    stopBtn.addEventListener("click", cancelPendingItems);

    tray.append(wave, avatars, textEl, timeEl, stopBtn);
  }

  const textEl = tray.querySelector(".activity-summary");
  const timeEl = tray.querySelector(".activity-elapsed");
  const stopBtn = tray.querySelector(".activity-stop-btn");

  if (isDispatchingOnly) {
    if (textEl) textEl.textContent = "지시 전달 중 · 비서 호출 준비 중";
    if (timeEl) timeEl.hidden = true;
    if (stopBtn) stopBtn.hidden = true;
    tray.hidden = false;
    return;
  }

  const starts = unique
    .map((it) => Date.parse(it.created_at || ""))
    .filter((ts) => Number.isFinite(ts));
  const earliest = starts.length ? Math.min(...starts) : Date.now();
  const elapsedSec = Math.max(0, Math.floor((Date.now() - earliest) / 1000));

  const summary = unique.length === 1
    ? `${NAMES[unique[0].source] || unique[0].source} · ${activityPhaseLabel(unique[0], elapsedSec)}`
    : `${unique.slice(0, 3).map((u) => NAMES[u.source] || u.source).join(", ")} 작업 중 (${unique.length}명)`;

  if (textEl) textEl.textContent = summary;
  if (timeEl) {
    if (elapsedSec > 0) {
      timeEl.hidden = false;
      timeEl.textContent = elapsedSec >= 30
        ? `· ${elapsedSec}초 · 평소보다 조금 걸리고 있어요`
        : `· ${elapsedSec}초`;
    } else {
      timeEl.hidden = true;
    }
  }
  if (stopBtn) {
    stopBtn.hidden = false;
    stopBtn.disabled = cancellingPending;
    stopBtn.textContent = cancellingPending ? "중지 중…" : "⏹ 중지";
  }
  tray.hidden = false;
}

function renderActivityTray(items) {
  const pending = (items || []).filter((i) => i.status === "pending" && !i.passed);
  activityAllPending = pending;
  const seen = new Set();
  const unique = [];
  for (const item of pending) {
    if (seen.has(item.source)) continue;
    seen.add(item.source);
    unique.push(item);
  }
  activityPendingCache = unique;
  paintActivityStatusLine();
  if (unique.length && !activityTimerId) {
    activityTimerId = setInterval(paintActivityStatusLine, 1000);
  }
}

// ------------------------------------------------------------------ 오른쪽 워크스페이스 (시각화 · 파일 + 협업 보드)

function setWorkspaceTab(tab) {
  workspaceTab = (tab === "board" || tab === "list") ? tab : "files";
  const filesTab = $("#ws-tab-files");
  const listTab = $("#ws-tab-list");
  const boardTab = $("#ws-tab-board");
  const filesPanel = $("#ws-panel-files");
  const listPanel = $("#ws-panel-list");
  const boardPanel = $("#ws-panel-board");
  if (filesTab) filesTab.setAttribute("aria-selected", String(workspaceTab === "files"));
  if (listTab) listTab.setAttribute("aria-selected", String(workspaceTab === "list"));
  if (boardTab) boardTab.setAttribute("aria-selected", String(workspaceTab === "board"));
  if (filesPanel) filesPanel.hidden = workspaceTab !== "files";
  if (listPanel) listPanel.hidden = workspaceTab !== "list";
  if (boardPanel) boardPanel.hidden = workspaceTab !== "board";
}
$("#ws-tab-files")?.addEventListener("click", () => setWorkspaceTab("files"));
$("#ws-tab-list")?.addEventListener("click", () => setWorkspaceTab("list"));
$("#ws-tab-board")?.addEventListener("click", () => setWorkspaceTab("board"));
$$(".ws-list-filter-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    wsFileListFilter = btn.dataset.wsFilter || "all";
    $$(".ws-list-filter-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
    lastRenderedArtifactsKey = "";
    renderWorkspace(lastItems);
  });
});

function syncWorkspaceSelectBar() {
  const bar = $("#ws-list-select-bar");
  const selectAll = $("#ws-select-all");
  const selectAllText = $("#ws-select-all-text");
  const countEl = $("#ws-select-count");
  const bulkBtn = $("#ws-bulk-delete-btn");
  if (!bar) return;

  const total = lastVisibleFileRows.length;
  bar.hidden = total === 0;
  if (total === 0) return;

  let selectedCount = 0;
  for (const art of lastVisibleFileRows) {
    if (selectedFileIds.has(art.id)) selectedCount++;
  }
  const allSelected = selectedCount === total;

  if (selectAll) {
    selectAll.checked = allSelected;
    selectAll.indeterminate = selectedCount > 0 && !allSelected;
    selectAll.disabled = bulkDeletingFiles;
  }
  if (selectAllText) {
    selectAllText.textContent = allSelected ? "전체 해제" : "전체 선택";
  }
  if (countEl) {
    countEl.hidden = selectedCount === 0;
    countEl.textContent = selectedCount > 0 ? `${selectedCount}개 선택됨` : "";
  }
  if (bulkBtn) {
    bulkBtn.hidden = selectedCount === 0;
    bulkBtn.disabled = bulkDeletingFiles;
    bulkBtn.textContent = bulkDeletingFiles
      ? "삭제 중..."
      : `선택 ${selectedCount}개 완전 삭제`;
  }
}

$("#ws-select-all")?.addEventListener("change", (ev) => {
  if (bulkDeletingFiles) return;
  const checked = !!ev.target.checked;
  for (const art of lastVisibleFileRows) {
    if (checked) selectedFileIds.add(art.id);
    else selectedFileIds.delete(art.id);
  }
  $$("#ws-file-list .ws-row-check").forEach((el) => {
    el.checked = checked;
    el.closest(".ws-list-row")?.classList.toggle("is-selected", checked);
  });
  syncWorkspaceSelectBar();
});

$("#ws-bulk-delete-btn")?.addEventListener("click", () => {
  if (bulkDeletingFiles) return;
  const targets = lastVisibleFileRows.filter((art) => selectedFileIds.has(art.id));
  if (!targets.length) return;
  permanentlyDeleteWorkspaceArtifacts(targets);
});

async function permanentlyDeleteWorkspaceArtifacts(targets) {
  if (!targets || !targets.length || bulkDeletingFiles) return;
  const msg = targets.length === 1
    ? (targets[0].url
      ? `'${targets[0].name}'을(를) 서버와 대화 첨부에서 완전히 삭제할까요? (되돌릴 수 없습니다)`
      : `'${targets[0].name}'을(를) 이 방의 파일 목록에서 영구 삭제할까요?`)
    : `선택한 ${targets.length}개 파일을 완전히 삭제할까요?\n업로드 파일은 서버와 대화 첨부에서 영구 삭제되며, 생성 파일은 모든 기기의 파일 목록에서 영구 제거됩니다.`;
  if (!window.confirm(msg)) return;

  bulkDeletingFiles = true;
  syncWorkspaceSelectBar();
  $$("#ws-file-list .ws-row-check, #ws-file-list .ws-list-btn.danger").forEach((el) => {
    el.disabled = true;
  });

  let succeeded = 0;
  let lastErr = null;
  try {
    for (const art of targets) {
      try {
        if (art.url) {
          const m = String(art.url).match(/\/api\/chat\/attachment\/([^/?#]+)/);
          const attId = m ? m[1] : "";
          if (!attId) throw new Error("첨부 ID를 확인할 수 없습니다.");
          await api(`/api/chat/attachment/${encodeURIComponent(attId)}`, { method: "DELETE" });
        } else {
          await api("/api/chat/artifact/delete", {
            method: "POST",
            body: JSON.stringify({ artifact_id: art.id }),
          });
        }
        serverDeletedArtifactIds.add(art.id);
        selectedFileIds.delete(art.id);
        if (selectedArtifactId === art.id) selectedArtifactId = null;
        succeeded++;
      } catch (err) {
        lastErr = err;
      }
    }
  } finally {
    bulkDeletingFiles = false;
  }

  if (succeeded > 0) {
    lastRenderedArtifactsKey = "";
    lastRenderedPreviewKey = "";
    lastFeedEtag = "";
    if (targets.length === 1) {
      showToast(`'${targets[0].name}'을(를) 완전히 삭제했습니다.`);
    } else if (!lastErr) {
      showToast(`선택한 파일 ${succeeded}개를 완전히 삭제했습니다.`);
    } else {
      showToast(`${succeeded}개 삭제 완료 (일부 실패: ${lastErr.message || lastErr})`);
    }
    await refreshFeed();
  } else {
    syncWorkspaceSelectBar();
    $$("#ws-file-list .ws-row-check, #ws-file-list .ws-list-btn.danger").forEach((el) => {
      el.disabled = false;
    });
    if (lastErr) setStatus(`파일 삭제 실패: ${lastErr.message || lastErr}`);
  }
}

async function permanentlyDeleteWorkspaceArtifact(art) {
  if (!art) return;
  await permanentlyDeleteWorkspaceArtifacts([art]);
}

function renderWorkspaceFileList(visibleNewestFirst, hiddenCount) {
  const host = $("#ws-file-list");
  if (!host) return;
  const validIds = new Set(visibleNewestFirst.map((a) => a.id));
  for (const id of [...selectedFileIds]) {
    if (!validIds.has(id)) selectedFileIds.delete(id);
  }

  const uploadedCount = visibleNewestFirst.filter((a) => !!a.url).length;
  const generatedCount = visibleNewestFirst.length - uploadedCount;
  $$(".ws-list-filter-btn").forEach((btn) => {
    const f = btn.dataset.wsFilter || "all";
    if (f === "all") btn.textContent = `전체 ${visibleNewestFirst.length}`;
    else if (f === "uploaded") btn.textContent = `업로드 ${uploadedCount}`;
    else if (f === "generated") btn.textContent = `생성 ${generatedCount}`;
  });

  const rows = visibleNewestFirst.filter((a) => {
    if (wsFileListFilter === "uploaded") return !!a.url;
    if (wsFileListFilter === "generated") return !a.url;
    return true;
  });
  lastVisibleFileRows = rows;

  host.innerHTML = "";
  if (!rows.length) {
    syncWorkspaceSelectBar();
    const empty = document.createElement("div");
    empty.className = "ws-empty";
    const p1 = document.createElement("p");
    p1.className = "ws-empty-title";
    p1.textContent = wsFileListFilter === "uploaded"
      ? "업로드된 파일이 없습니다"
      : (wsFileListFilter === "generated" ? "생성된 파일이 없습니다" : "파일이 없습니다");
    const p2 = document.createElement("p");
    p2.className = "ws-empty-sub";
    p2.textContent = "사진·문서를 첨부하거나 비서에게 시각화·코드 제작을 요청하면 이곳에 목록으로 정리됩니다.";
    empty.append(p1, p2);
    if (hiddenCount > 0) {
      const rb = document.createElement("button");
      rb.type = "button";
      rb.className = "ws-list-btn";
      rb.textContent = `숨긴 파일 ${hiddenCount}개 복원`;
      rb.addEventListener("click", () => {
        dismissedArtifactIds.clear();
        lastRenderedArtifactsKey = "";
        renderWorkspace(lastItems);
      });
      empty.appendChild(rb);
    }
    host.appendChild(empty);
    return;
  }

  for (const art of rows) {
    const isUploaded = !!art.url;
    const isChecked = selectedFileIds.has(art.id);
    const row = document.createElement("div");
    row.className = "ws-list-row" + (isChecked ? " is-selected" : "");

    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.className = "ws-row-check";
    chk.dataset.artId = art.id;
    chk.checked = isChecked;
    chk.disabled = bulkDeletingFiles;
    chk.setAttribute("aria-label", `${art.name} 선택`);
    chk.addEventListener("change", () => {
      if (chk.checked) selectedFileIds.add(art.id);
      else selectedFileIds.delete(art.id);
      row.classList.toggle("is-selected", chk.checked);
      syncWorkspaceSelectBar();
    });

    const icon = document.createElement("span");
    icon.className = "ws-list-icon " + (isUploaded ? "is-uploaded" : "is-generated");
    icon.textContent = art.kind === "image" ? "🖼️" : (art.kind === "html" || art.kind === "svg" ? "✨" : "📄");

    const info = document.createElement("div");
    info.className = "ws-list-info";
    const titleRow = document.createElement("div");
    titleRow.className = "ws-list-title-row";
    const nameEl = document.createElement("span");
    nameEl.className = "ws-list-name";
    nameEl.textContent = art.name;
    nameEl.title = art.name;
    const tagEl = document.createElement("span");
    tagEl.className = "ws-list-badge " + (isUploaded ? "is-uploaded" : "is-generated");
    tagEl.textContent = isUploaded ? "업로드" : "생성";
    titleRow.append(nameEl, tagEl);

    const sub = document.createElement("span");
    sub.className = "ws-list-sub";
    const shortT = art.ts ? fmtShortTime(art.ts) : "";
    sub.textContent = shortT ? `${art.author} · ${shortT}` : art.author;
    info.append(titleRow, sub);

    const acts = document.createElement("div");
    acts.className = "ws-list-actions";
    const viewBtn = document.createElement("button");
    viewBtn.type = "button";
    viewBtn.className = "ws-list-btn";
    viewBtn.textContent = "보기";
    viewBtn.addEventListener("click", () => {
      selectedArtifactId = art.id;
      setWorkspaceTab("files");
      renderWorkspace(lastItems);
    });
    const dlBtn = document.createElement("button");
    dlBtn.type = "button";
    dlBtn.className = "ws-list-btn";
    dlBtn.textContent = "저장";
    dlBtn.title = "다운로드";
    dlBtn.addEventListener("click", () => downloadArtifact(art));

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "ws-list-btn danger";
    delBtn.textContent = "삭제";
    delBtn.title = "서버와 목록에서 완전 삭제";
    delBtn.disabled = bulkDeletingFiles;
    delBtn.addEventListener("click", () => permanentlyDeleteWorkspaceArtifact(art));

    acts.append(viewBtn, dlBtn, delBtn);
    row.append(chk, icon, info, acts);
    host.appendChild(row);
  }
  syncWorkspaceSelectBar();
}

const CODE_EXT_MAP = {
  html: "html", htm: "html", svg: "svg",
  python: "py", py: "py", javascript: "js", js: "js",
  typescript: "ts", ts: "ts", json: "json", css: "css",
  bash: "sh", sh: "sh", zsh: "sh", sql: "sql",
  swift: "swift", xml: "xml", yaml: "yaml", yml: "yaml",
};

const FENCE_OPEN_RE = /^\s*(`{3,})\s*([A-Za-z0-9_+.-]*)(?:[:\s]+([^\n`]+))?\s*$/;
const FENCE_CLOSE_RE = /^\s*(`{3,})\s*$/;

function isVisualFence(lang, body) {
  if (lang === "html" || lang === "htm" || lang === "svg" || lang === "mermaid") return true;
  const trimmed = (body || "").trim().toLowerCase();
  return !lang && (trimmed.startsWith("<!doctype html") || trimmed.startsWith("<html") || trimmed.startsWith("<svg"));
}

function repairTruncatedVisual(lang, body) {
  const lower = (body || "").toLowerCase();
  let out = body || "";
  if (lang === "html" || lang === "htm" || lower.includes("<!doctype html") || lower.includes("<html")) {
    if (lower.lastIndexOf("<script") > lower.lastIndexOf("</script")) out += "\n</script>";
    if (lower.lastIndexOf("<style") > lower.lastIndexOf("</style")) out += "\n</style>";
    if (!lower.includes("</body>")) out += "\n</body>";
    if (!lower.includes("</html>")) out += "\n</html>";
  } else if (lang === "svg" || lower.includes("<svg")) {
    if (!lower.includes("</svg>")) out += "\n</svg>";
  }
  return out;
}

function extractHtmlTitleFilename(html) {
  const m = String(html || "").match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m) return "";
  const cleaned = m[1].replace(/\s+/g, " ").replace(/[/\\:?*"<>|]+/g, " ").trim();
  if (!cleaned) return "";
  const short = cleaned.length > 40 ? cleaned.slice(0, 40).trim() : cleaned;
  return short.toLowerCase().endsWith(".html") ? short : `${short}.html`;
}

function parseCodeFences(text) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const fences = [];
  const kept = [];
  let inFence = false;
  let openTicks = 3;
  let openLang = "";
  let openName = "";
  let openHeader = "";
  let buf = [];

  for (const line of lines) {
    if (!inFence) {
      const m = line.match(FENCE_OPEN_RE);
      if (m) {
        inFence = true;
        openTicks = m[1].length;
        openLang = (m[2] || "").trim().toLowerCase();
        openName = (m[3] || "").trim();
        openHeader = line;
        buf = [];
        continue;
      }
      kept.push(line);
    } else {
      const mc = line.match(FENCE_CLOSE_RE);
      if (mc && mc[1].length >= openTicks) {
        const body = buf.join("\n").trim();
        const visual = isVisualFence(openLang, body);
        if (body) fences.push({ lang: openLang, name: openName, body, isVisual: visual });
        if (!visual) {
          kept.push(openHeader, ...buf, line);
        }
        inFence = false;
        openLang = "";
        openName = "";
        openHeader = "";
        buf = [];
      } else {
        buf.push(line);
      }
    }
  }

  // Recover truncated/unclosed trailing visual HTML/SVG/Mermaid fence
  if (inFence) {
    const rawBody = buf.join("\n").trim();
    if (rawBody && isVisualFence(openLang, rawBody)) {
      const repaired = repairTruncatedVisual(openLang, rawBody);
      fences.push({ lang: openLang, name: openName, body: repaired, isVisual: true });
    } else {
      kept.push(openHeader, ...buf);
    }
  }

  const strippedText = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { fences, strippedText };
}

const KATEX_AUTO_SNIPPET = [
  '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.18.2/dist/katex.min.css" integrity="sha256-fckbkmCNtfNSPP2lIN82MHsrOJ4XJdcazm5O+N7gZsc=" crossorigin="anonymous">',
  '<script defer src="https://cdn.jsdelivr.net/npm/katex@0.18.2/dist/katex.min.js" integrity="sha256-kDVNtgKTbYE9qt2jkaQ3bQcfXRJB2M/d8JHfTC44cw0=" crossorigin="anonymous"><\/script>',
  '<script defer src="https://cdn.jsdelivr.net/npm/katex@0.18.2/dist/contrib/auto-render.min.js" integrity="sha256-5TctGZvNrotN5x0PfOunKkuhJ3SifGCm8fd9A7MijuQ=" crossorigin="anonymous" onload="if(window.renderMathInElement){renderMathInElement(document.body,{delimiters:[{left:\'$$\',right:\'$$\',display:true},{left:\'\\\\[\',right:\'\\\\]\',display:true},{left:\'\\\\(\',right:\'\\\\)\',display:false},{left:\'$\',right:\'$\',display:false}],ignoredTags:[\'script\',\'noscript\',\'style\',\'textarea\',\'pre\',\'code\'],throwOnError:false});}"><\/script>',
].join("\n");

function injectKaTeXIntoHTML(html) {
  const str = String(html || "");
  const lower = str.toLowerCase();
  if (lower.includes("katex") || lower.includes("mathjax")) return str;
  if (!str.includes("$$") && !str.includes("\\(") && !str.includes("\\[") && !str.includes("$")) return str;
  if (/<\/head>/i.test(str)) return str.replace(/<\/head>/i, `\n${KATEX_AUTO_SNIPPET}\n</head>`);
  if (/<\/body>/i.test(str)) return str.replace(/<\/body>/i, `\n${KATEX_AUTO_SNIPPET}\n</body>`);
  return `${str}\n${KATEX_AUTO_SNIPPET}`;
}

const artifactItemCache = new Map();

function extractArtifactsForItem(item) {
  if (!item || item.passed) return [];
  const bodyText = item.source === "web" ? (item.message || "") : (item.reply || "");
  const attLen = (item.attachments || []).length;
  const cacheKey = `${item.id}|${item.replied_at || item.created_at || ""}|${bodyText.length}|${attLen}`;
  const cached = artifactItemCache.get(cacheKey);
  if (cached) return cached;

  const out = [];
  const author = NAMES[item.source] || item.source || "비서";
  const ts = item.replied_at || item.created_at || "";

  for (const att of (item.attachments || [])) {
    const id = `att:${item.id}:${att.id}`;
    const name = att.filename || "attachment";
    const ext = (name.split(".").pop() || "").toLowerCase();
    let kind = "file";
    if (att.kind === "image" || /^(png|jpe?g|gif|webp)$/i.test(ext)) kind = "image";
    else if (att.kind === "video" || /^(mp4|mov|m4v|webm|ogv)$/i.test(ext)) kind = "video";
    else if (att.kind === "audio" || /^(mp3|m4a|wav|ogg|aac|flac)$/i.test(ext)) kind = "audio";
    else if (ext === "html" || ext === "htm") kind = "html_url";
    else if (ext === "svg") kind = "svg_url";
    out.push({
      id, name, source: item.source || "web", author, kind,
      ext: ext || att.kind || "file", url: att.url, content: null, ts,
    });
  }

  if (bodyText.includes("```")) {
    const { fences } = parseCodeFences(bodyText);
    let blockIdx = 0;
    for (const block of fences) {
      const langRaw = block.lang;
      const code = block.body;
      if (!code || code.length < 24) continue;
      if (langRaw === "markdown" || langRaw === "md" || langRaw === "text" || langRaw === "txt") continue;
      blockIdx += 1;
      const lowerCode = code.toLowerCase();
      const ext = CODE_EXT_MAP[langRaw]
        || (lowerCode.startsWith("<!doctype") || lowerCode.startsWith("<html") ? "html"
          : (lowerCode.startsWith("<svg") ? "svg" : (langRaw || "txt")));
      if (ext === "txt" && !langRaw) continue;
      const id = `code:${item.id}:${blockIdx}`;
      const kind = (ext === "html" || ext === "svg") ? ext : "code";
      const safeAuthor = (item.source || "agent").toLowerCase();
      const titleName = (!block.name && ext === "html") ? extractHtmlTitleFilename(code) : "";
      const filename = block.name || titleName || `${safeAuthor}-file-${blockIdx}.${ext}`;
      const offloadMatch = code.match(/<!--\s*ai-office-html-artifact:(ha_[0-9a-f]{16,32})\s*-->/i);
      const htmlArtifactId = offloadMatch ? offloadMatch[1] : null;
      const resolvedContent = htmlArtifactId
        ? (htmlArtifactContentCache.get(htmlArtifactId) || null)
        : code;
      out.push({
        id, name: filename, source: item.source || "web",
        author, kind, ext, url: null, content: resolvedContent, htmlArtifactId, ts,
      });
    }
  }

  if (artifactItemCache.size > 300) {
    const firstKey = artifactItemCache.keys().next().value;
    if (firstKey !== undefined) artifactItemCache.delete(firstKey);
  }
  artifactItemCache.set(cacheKey, out);
  return out;
}

function extractWorkspaceArtifacts(items) {
  const out = [];
  for (const item of (items || [])) {
    const found = extractArtifactsForItem(item);
    for (const art of found) out.push(art);
  }
  return out;
}

function renderWorkspace(items) {
  const allArtifacts = extractWorkspaceArtifacts(items)
    .filter((a) => !serverDeletedArtifactIds.has(a.id));
  const visible = allArtifacts.filter((a) => !dismissedArtifactIds.has(a.id));
  const hiddenCount = allArtifacts.length - visible.length;
  const newestFirst = [...visible].reverse();

  const badge = $("#workspace-badge");
  if (badge) {
    badge.textContent = String(visible.length);
    badge.hidden = visible.length === 0;
  }

  // 협업 보드 렌더링
  renderCollabBoard(items);

  // 선택된 파일 보정
  if (!selectedArtifactId || !visible.some((a) => a.id === selectedArtifactId)) {
    selectedArtifactId = newestFirst.length ? newestFirst[0].id : null;
  }

  const tabsKey = newestFirst.map((a) => a.id).join("|") + "::" + selectedArtifactId + "::" + hiddenCount + "::" + wsFileListFilter;
  if (tabsKey !== lastRenderedArtifactsKey) {
    lastRenderedArtifactsKey = tabsKey;
    renderWorkspaceFileList(newestFirst, hiddenCount);
    const tabsWrap = $("#ws-file-tabs-wrap");
    const tabsEl = $("#ws-file-tabs");
    const restoreBtn = $("#ws-restore-btn");
    if (tabsWrap && tabsEl) {
      tabsWrap.hidden = visible.length === 0 && hiddenCount === 0;
      tabsEl.innerHTML = "";
      let recentTop3 = newestFirst.slice(0, 3);
      const selectedArt = newestFirst.find((a) => a.id === selectedArtifactId);
      if (selectedArt && !recentTop3.some((a) => a.id === selectedArt.id)) {
        recentTop3 = [selectedArt, ...newestFirst.filter((a) => a.id !== selectedArt.id).slice(0, 2)];
      }
      for (const art of recentTop3) {
        const chip = document.createElement("div");
        chip.className = "ws-file-chip" + (art.id === selectedArtifactId ? " active" : "");

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ws-file-chip-btn";
        btn.textContent = art.name;
        btn.title = `${art.name} (${art.author})`;
        btn.addEventListener("click", () => {
          selectedArtifactId = art.id;
          renderWorkspace(lastItems);
        });

        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "ws-file-chip-close";
        closeBtn.title = "이 파일 탭 숨기기";
        closeBtn.setAttribute("aria-label", `${art.name} 숨기기`);
        closeBtn.textContent = "✕";
        closeBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          dismissedArtifactIds.add(art.id);
          if (selectedArtifactId === art.id) selectedArtifactId = null;
          renderWorkspace(lastItems);
        });

        chip.append(btn, closeBtn);
        tabsEl.appendChild(chip);
      }
      if (newestFirst.length > 3) {
        const moreBtn = document.createElement("button");
        moreBtn.type = "button";
        moreBtn.className = "ws-more-btn";
        moreBtn.textContent = `전체 ${newestFirst.length}개 →`;
        moreBtn.title = "파일 탭에서 전체 파일 목록 보기 및 삭제";
        moreBtn.addEventListener("click", () => setWorkspaceTab("list"));
        tabsEl.appendChild(moreBtn);
      }
      if (restoreBtn) {
        restoreBtn.hidden = hiddenCount === 0;
        restoreBtn.textContent = `숨긴 파일 ${hiddenCount}개 복원`;
      }
    }
  }

  const activeArt = visible.find((a) => a.id === selectedArtifactId) || null;
  const previewKey = activeArt ? `${activeArt.id}:${(activeArt.content || "").length}:${activeArt.url || ""}` : "empty";
  if (previewKey === lastRenderedPreviewKey) return;
  lastRenderedPreviewKey = previewKey;

  const toolbar = $("#ws-file-toolbar");
  const preview = $("#ws-file-preview");
  if (!preview || !toolbar) return;

  if (!activeArt) {
    toolbar.hidden = true;
    preview.innerHTML = `
      <div class="ws-empty">
        <p class="ws-empty-title">생성·첨부된 파일이 여기에 표시됩니다</p>
        <p class="ws-empty-sub">HTML 시각화, SVG, 이미지, 코드 파일 등이 생성되면 바로 미리보고 다운로드할 수 있습니다.</p>
      </div>`;
    return;
  }

  toolbar.hidden = false;
  const badgeHost = $("#ws-file-badge");
  if (badgeHost) {
    badgeHost.innerHTML = "";
    badgeHost.appendChild(createAgentBadge(activeArt.source || "web", "agent-badge-sm"));
  }
  $("#ws-file-name").textContent = activeArt.name;
  $("#ws-file-sub").textContent = `${activeArt.author} · ${activeArt.ext.toUpperCase()}`;

  const copyBtn = $("#ws-copy-btn");
  const dlBtn = $("#ws-download-btn");
  if (copyBtn) {
    copyBtn.hidden = !activeArt.content;
    copyBtn.onclick = async () => {
      if (!activeArt.content) return;
      try {
        await navigator.clipboard.writeText(activeArt.content);
        copyBtn.textContent = "복사됨 ✓";
        setTimeout(() => { copyBtn.textContent = "복사"; }, 1400);
      } catch {}
    };
  }
  if (dlBtn) {
    dlBtn.onclick = () => downloadArtifact(activeArt);
  }

  preview.innerHTML = "";
  if (activeArt.kind === "html") {
    if (activeArt.htmlArtifactId && !activeArt.content) {
      preview.innerHTML = '<div class="ws-empty"><p class="ws-empty-title">시각화 불러오는 중…</p></div>';
      const aid = activeArt.htmlArtifactId;
      if (!htmlArtifactInFlight.has(aid) && sessionToken) {
        htmlArtifactInFlight.add(aid);
        const token = sessionToken;
        fetch(CONFIG.RELAY_URL + `/api/chat/html-artifact/${encodeURIComponent(aid)}`, {
          headers: { Authorization: `Bearer ${sessionToken}` },
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((res) => {
            if (token === sessionToken && res && typeof res.content === "string") {
              htmlArtifactContentCache.set(aid, res.content);
              artifactItemCache.clear();
              lastRenderedPreviewKey = "";
              renderWorkspace(lastItems);
            }
          })
          .catch(() => {})
          .finally(() => htmlArtifactInFlight.delete(aid));
      }
    } else {
      const iframe = document.createElement("iframe");
      iframe.className = "ws-preview-iframe";
      iframe.setAttribute("sandbox", "allow-scripts");
      iframe.srcdoc = injectKaTeXIntoHTML(activeArt.content || "");
      preview.appendChild(iframe);
    }
  } else if (activeArt.kind === "svg") {
    const iframe = document.createElement("iframe");
    iframe.className = "ws-preview-iframe";
    iframe.setAttribute("sandbox", "allow-scripts");
    iframe.srcdoc = `<!DOCTYPE html><html><body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#fff;">${activeArt.content}</body></html>`;
    preview.appendChild(iframe);
  } else if (activeArt.kind === "code") {
    const pre = document.createElement("pre");
    pre.className = "ws-preview-code";
    pre.textContent = activeArt.content;
    preview.appendChild(pre);
  } else if (activeArt.kind === "image" && activeArt.url) {
    const wrap = document.createElement("div");
    wrap.className = "ws-preview-img-wrap";
    const img = document.createElement("img");
    img.alt = activeArt.name;
    img.title = "터치하여 전체 화면 보기";
    fetchAuthBlobUrl(activeArt.url).then((u) => { if (u) img.src = u; });
    img.addEventListener("click", () => {
      if (img.currentSrc || img.src) {
        openImageViewer(img.currentSrc || img.src, activeArt.name || "사진", img.currentSrc || img.src);
      }
    });
    wrap.appendChild(img);
    preview.appendChild(wrap);
  } else if (activeArt.kind === "video" && activeArt.url) {
    const wrap = document.createElement("div");
    wrap.className = "ws-preview-media-wrap";
    const video = document.createElement("video");
    video.className = "ws-preview-video";
    video.controls = true;
    video.playsInline = true;
    video.preload = "metadata";
    fetchAuthBlobUrl(activeArt.url).then((u) => { if (u) video.src = u; });
    wrap.appendChild(video);
    preview.appendChild(wrap);
  } else if (activeArt.kind === "audio" && activeArt.url) {
    const wrap = document.createElement("div");
    wrap.className = "ws-preview-media-wrap ws-preview-audio-wrap";
    const title = document.createElement("p");
    title.className = "ws-empty-title";
    title.textContent = `🎵 ${activeArt.name}`;
    const audio = document.createElement("audio");
    audio.className = "ws-preview-audio";
    audio.controls = true;
    audio.preload = "metadata";
    fetchAuthBlobUrl(activeArt.url).then((u) => { if (u) audio.src = u; });
    wrap.append(title, audio);
    preview.appendChild(wrap);
  } else if (activeArt.url) {
    const box = document.createElement("div");
    box.className = "ws-empty";
    const p1 = document.createElement("p");
    p1.className = "ws-empty-title";
    p1.textContent = activeArt.name;
    const p2 = document.createElement("p");
    p2.className = "ws-empty-sub";
    p2.textContent = "오른쪽 위 다운로드 버튼을 눌러 파일을 저장해 확인하세요.";
    box.append(p1, p2);
    preview.appendChild(box);
  }
}

$("#ws-restore-btn")?.addEventListener("click", () => {
  dismissedArtifactIds.clear();
  lastRenderedArtifactsKey = "";
  renderWorkspace(lastItems);
});

const blobUrlCache = new Map();
const BLOB_CACHE_MAX = 40;

function clearBlobUrlCache() {
  for (const url of blobUrlCache.values()) {
    try { URL.revokeObjectURL(url); } catch {}
  }
  blobUrlCache.clear();
}

async function fetchAuthBlobUrl(urlPath) {
  if (!urlPath) return null;
  if (blobUrlCache.has(urlPath)) {
    const hit = blobUrlCache.get(urlPath);
    blobUrlCache.delete(urlPath);
    blobUrlCache.set(urlPath, hit);
    return hit;
  }
  try {
    const resp = await fetch(CONFIG.RELAY_URL + urlPath, {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    if (!resp.ok) return null;
    const blob = await resp.blob();
    const objUrl = URL.createObjectURL(blob);
    if (blobUrlCache.size >= BLOB_CACHE_MAX) {
      const oldestKey = blobUrlCache.keys().next().value;
      const oldestUrl = blobUrlCache.get(oldestKey);
      blobUrlCache.delete(oldestKey);
      if (oldestUrl) { try { URL.revokeObjectURL(oldestUrl); } catch {} }
    }
    blobUrlCache.set(urlPath, objUrl);
    return objUrl;
  } catch {
    return null;
  }
}

async function downloadArtifact(art) {
  if (art.content != null) {
    const mime = art.ext === "html" ? "text/html;charset=utf-8"
      : art.ext === "svg" ? "image/svg+xml;charset=utf-8"
      : "text/plain;charset=utf-8";
    const blob = new Blob([art.content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = art.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    return;
  }
  if (art.url) {
    const url = await fetchAuthBlobUrl(art.url);
    if (!url) return;
    const a = document.createElement("a");
    a.href = url;
    a.download = art.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
}

function renderCollabBoard(items) {
  const grid = $("#ws-board-grid");
  if (!grid) return;
  const agents = ["muse", "gemini", "claude", "antigravity"];
  grid.innerHTML = "";
  for (const ag of agents) {
    const agItems = (items || []).filter((i) => i.source === ag && !i.passed);
    const pending = agItems.some((i) => i.status === "pending");
    const lastDone = [...agItems].reverse().find((i) => i.reply || (i.attachments || []).length);

    const card = document.createElement("div");
    card.className = "board-card " + (pending ? "working" : (lastDone ? "done" : ""));

    const head = document.createElement("div");
    head.className = "board-card-head";
    const nameEl = document.createElement("span");
    nameEl.className = "board-agent";
    nameEl.appendChild(createAgentBadge(ag, "agent-badge-md"));
    const nm = document.createElement("span");
    nm.textContent = NAMES[ag] || ag;
    nameEl.appendChild(nm);
    const stEl = document.createElement("span");
    stEl.className = "board-status";
    stEl.textContent = pending ? "작업 중…" : (lastDone ? "응답 완료" : "대기 중");
    head.append(nameEl, stEl);

    const snip = document.createElement("p");
    snip.className = "board-snippet";
    snip.textContent = lastDone
      ? (lastDone.reply || "(첨부 파일)").replace(/\s+/g, " ").slice(0, 180)
      : "이 세션에서 아직 발언이 없습니다.";

    card.append(head, snip);
    if (lastDone) {
      const t = document.createElement("span");
      t.className = "board-time";
      t.textContent = fmtShortTime(lastDone.replied_at || lastDone.created_at);
      card.appendChild(t);
    }
    grid.appendChild(card);
  }
}

// ------------------------------------------------------------------ 새 버전 알림
const APP_VERSION = (document.currentScript?.src.match(/[?&]v=([^&#]+)/) || [])[1] || "";
const UPDATE_CHECK_MS = 5 * 60 * 1000;
let lastUpdateCheck = 0;

async function checkForUpdate() {
  if (!APP_VERSION || !$("#update-bar") || !$("#update-bar").hidden) return;
  if (Date.now() - lastUpdateCheck < 60 * 1000) return;
  lastUpdateCheck = Date.now();
  try {
    const url = new URL("index.html", location.href);
    url.searchParams.set("check", String(Date.now()));
    const resp = await fetch(url, { cache: "no-store" });
    if (!resp.ok) return;
    const live = ((await resp.text()).match(/app\.js\?v=([^"'&#\s]+)/) || [])[1];
    if (live && live !== APP_VERSION) $("#update-bar").hidden = false;
  } catch { /* 오프라인이면 다음에 다시 */ }
}

$("#update-reload")?.addEventListener("click", () => location.reload());
setInterval(() => { if (!document.hidden) checkForUpdate(); }, UPDATE_CHECK_MS);
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkForUpdate(); });
checkForUpdate();


// ------------------------------------------------------------------ 공식 에이전트 원형 배지 · 테마 · 브리핑/안건 시트

const AGENT_LOGO_SRC = {
  muse: "logo-muse-jolly.png?v=3",
  gemini: "logo-gemini.svg?v=1",
  claude: "logo-claude.svg?v=1",
  antigravity: "logo-antigravity.svg?v=1",
  gpt: "logo-gpt.svg?v=1",
};

function createAgentBadge(source, sizeClass = "agent-badge-sm") {
  const wrap = document.createElement("span");
  const logo = AGENT_LOGO_SRC[source];
  if (logo) {
    wrap.className = `agent-badge ${sizeClass} badge-${source}`;
    const img = document.createElement("img");
    img.src = logo;
    img.alt = NAMES[source] || source;
    wrap.appendChild(img);
  } else {
    wrap.className = `agent-badge ${sizeClass} badge-fallback`;
    wrap.textContent = (NAMES[source] || source || "?").slice(0, 1);
  }
  return wrap;
}

function stripVisualBlocks(text) {
  if (!text) return "";
  if (!text.includes("```")) return text.trim();
  return parseCodeFences(text).strippedText;
}

function escapeHtmlAttr(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function renderMathHTML(tex, displayMode) {
  const clean = String(tex || "").trim();
  if (!clean) return "";
  if (window.katex && typeof window.katex.renderToString === "function") {
    try {
      const rendered = window.katex.renderToString(clean, {
        displayMode: !!displayMode,
        throwOnError: false,
        strict: false,
      });
      return displayMode
        ? `<div class="math-block">${rendered}</div>`
        : `<span class="math-inline">${rendered}</span>`;
    } catch {}
  }
  const escaped = escapeHtmlAttr(clean);
  return displayMode
    ? `<div class="math-block math-pending math-fallback" data-display="1" data-latex="${escaped}">${escaped}</div>`
    : `<span class="math-inline math-pending math-fallback" data-display="0" data-latex="${escaped}">${escaped}</span>`;
}

window.hydratePendingMath = function hydratePendingMath() {
  if (!window.katex || typeof window.katex.renderToString !== "function") return;
  document.querySelectorAll(".math-pending[data-latex]").forEach((el) => {
    const tex = el.getAttribute("data-latex") || "";
    const displayMode = el.getAttribute("data-display") === "1";
    try {
      el.innerHTML = window.katex.renderToString(tex, {
        displayMode,
        throwOnError: false,
        strict: false,
      });
      el.classList.remove("math-pending", "math-fallback");
    } catch {}
  });
};

const CURRENCY_ONLY_RE = /^\s*\d[\d,.\s]*(?:[kKmMbB]|원|달러|USD|KRW)?\s*$/;

function escapeHtmlText(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function highlightCodeSyntax(code, lang) {
  const norm = String(lang || "").toLowerCase();
  const isShell = ["bash", "sh", "zsh", "shell", "console", "terminal"].includes(norm);
  const esc = escapeHtmlText(code);
  if (!isShell) {
    // Lightweight safe highlighting for strings, comments, and common keywords
    return esc.replace(
      /(#[^\n]*|\/\/[^\n]*|"(?:\\.|[^"\n])*"|'(?:\\.|[^'\n])*'|\b(?:def|class|return|import|from|const|let|var|function|async|await|if|else|for|while|try|catch|true|false|null|None|func|struct|guard)\b)/g,
      (m) => {
        if (m.startsWith("#") || m.startsWith("//")) return `<span class="tok-cmt">${m}</span>`;
        if (m.startsWith('"') || m.startsWith("'")) return `<span class="tok-str">${m}</span>`;
        return `<span class="tok-kw">${m}</span>`;
      }
    );
  }
  // Shell command highlighting matching Antigravity / Claude Code card palette
  const tokenRe = /("(?:\\.|[^"])*"|'(?:[^']*)'|#[^\n]*|&&|\|\||\||\s--?[A-Za-z0-9][A-Za-z0-9_-]*|\b(?:git|bash|sh|zsh|ssh|scp|curl|open|python3|python|pip|pip3|npm|npx|node|brew|sudo|chmod|mkdir|cp|mv|rm|cat|echo|cd|ls|sed|grep|rg|awk|tar|ditto|xattr|systemctl|journalctl|gh|pytest|swiftc|docker)\b)/g;
  return esc.replace(tokenRe, (m) => {
    if (m.startsWith("#")) return `<span class="tok-cmt">${m}</span>`;
    if (m.startsWith('"') || m.startsWith("'")) return `<span class="tok-str">${m}</span>`;
    if (m === "&&" || m === "||" || m === "|") return `<span class="tok-op">${m}</span>`;
    if (/^\s-/.test(m)) return m[0] + `<span class="tok-flag">${m.slice(1)}</span>`;
    return `<span class="tok-cmd">${m}</span>`;
  });
}

function renderCodeCardHTML(lang, rawCode) {
  const cleanCode = String(rawCode || "").replace(/^\n+|\n+$/g, "");
  const label = (lang || "code").toLowerCase();
  const highlighted = highlightCodeSyntax(cleanCode, label);
  const encoded = escapeHtmlAttr(cleanCode);
  return (
    `<div class="code-card" data-lang="${escapeHtmlAttr(label)}">` +
      `<div class="code-card-head">` +
        `<span class="code-card-lang">${escapeHtmlText(label)}</span>` +
        `<button type="button" class="code-copy-btn" data-copy-code="${encoded}" aria-label="코드 복사" title="클립보드에 복사">` +
          `<svg class="copy-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2.5"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>` +
          `<span class="copy-lbl">복사</span>` +
        `</button>` +
      `</div>` +
      `<pre class="code-card-pre"><code>${highlighted}</code></pre>` +
    `</div>`
  );
}

function formatRichText(text) {
  const placeholders = [];
  const stash = (html) => {
    const idx = placeholders.length;
    placeholders.push(html);
    return `\u0000TOK${idx}\u0000`;
  };

  let src = String(text || "").replace(/\r\n/g, "\n");
  // 0. Extract fenced code blocks first -> Antigravity/Claude-Code style copyable cards
  src = src.replace(/(^|\n)```([A-Za-z0-9_+#.-]*)(?:[ \t]+[^\n]*)?\n([\s\S]*?)\n```(?=[ \t]*(?:\n|$))/g, (_, lead, lang, code) => {
    return `${lead}${stash(renderCodeCardHTML(lang, code))}`;
  });
  // 1. Protect inline code first so $vars inside code are never treated as LaTeX
  src = src.replace(/`([^`\n]+)`/g, (_, code) => {
    const esc = code.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return stash(`<code class="inline-code">${esc}</code>`);
  });

  // 2. Extract display math blocks: $$...$$ or \[...\]
  src = src.replace(/\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g, (_, a, b) => {
    return stash(renderMathHTML(a ?? b, true));
  });

  // 3. Extract inline math: \(...\) and $...$ (ignoring plain currency)
  src = src.replace(/\\\(([^\n]+?)\\\)/g, (_, inner) => stash(renderMathHTML(inner, false)));
  src = src.replace(/(?<![\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g, (whole, inner) => {
    if (CURRENCY_ONLY_RE.test(inner)) return whole;
    return stash(renderMathHTML(inner, false));
  });

  const formatInline = (cellText) => {
    let h = highlightMentions(cellText.trim());
    h = h.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    return h;
  };

  // 3.5. Extract GFM Markdown tables -> semantic responsive <table>
  const splitRow = (line) => {
    let trimmed = line.trim();
    if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
    if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
    return trimmed.split("|").map((c) => c.trim());
  };
  const isSepRow = (line) => {
    if (!line || !line.includes("-")) return false;
    const cells = splitRow(line);
    return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
  };
  const parseAlign = (cell) => {
    const t = cell.trim();
    if (t.startsWith(":") && t.endsWith(":")) return "center";
    if (t.endsWith(":")) return "right";
    return "left";
  };

  const rawLines = src.split("\n");
  const outLines = [];
  for (let i = 0; i < rawLines.length; i++) {
    if (
      i + 1 < rawLines.length &&
      rawLines[i].includes("|") &&
      isSepRow(rawLines[i + 1])
    ) {
      const headers = splitRow(rawLines[i]);
      const sepCells = splitRow(rawLines[i + 1]);
      if (headers.length >= 2 && sepCells.length >= 2) {
        const colCount = Math.max(headers.length, sepCells.length);
        const aligns = Array.from({ length: colCount }, (_, idx) => parseAlign(sepCells[idx] || "---"));
        const bodyRows = [];
        let j = i + 2;
        while (j < rawLines.length && rawLines[j].includes("|") && rawLines[j].trim() !== "") {
          if (rawLines[j].includes("\u0000TOK") && !rawLines[j].replace(/\u0000TOK\d+\u0000/g, "").includes("|")) {
            break;
          }
          bodyRows.push(splitRow(rawLines[j]));
          j++;
        }
        if (bodyRows.length > 0) {
          const ths = Array.from({ length: colCount }, (_, idx) => {
            const al = aligns[idx] !== "left" ? ` style="text-align:${aligns[idx]}"` : "";
            return `<th${al}>${formatInline(headers[idx] || "")}</th>`;
          }).join("");
          const trs = bodyRows.map((row) => {
            const tds = Array.from({ length: colCount }, (_, idx) => {
              const al = aligns[idx] !== "left" ? ` style="text-align:${aligns[idx]}"` : "";
              return `<td${al}>${formatInline(row[idx] || "")}</td>`;
            }).join("");
            return `<tr>${tds}</tr>`;
          }).join("");
          outLines.push(
            stash(
              `<div class="md-table-wrap" tabindex="0" role="region" aria-label="표">` +
              `<table class="md-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>` +
              `</div>`
            )
          );
          i = j - 1;
          continue;
        }
      }
    }
    outLines.push(rawLines[i]);
  }
  src = outLines.join("\n");

  // 4. Escape prose, highlight @mentions and **bold**
  let html = highlightMentions(src);
  html = html.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");

  // 5. Restore stashed inline code, tables, and rendered math (nested tokens supported)
  for (let pass = 0; pass < 3 && /\u0000TOK\d+\u0000/.test(html); pass++) {
    html = html.replace(/\u0000TOK(\d+)\u0000/g, (_, idx) => placeholders[Number(idx)] ?? "");
  }
  return html;
}

function openWorkspaceArtifact(id) {
  dismissedArtifactIds.delete(id);
  selectedArtifactId = id;
  setWorkspaceTab("files");
  workspaceOpen = true;
  if (!isDesktopViewport()) sessionsOpen = false;
  syncPaneVisibility();
  lastRenderedArtifactsKey = "";
  lastRenderedPreviewKey = "";
  renderWorkspace(lastItems);
}

const infoDialog = $("#info-dialog");
$("#info-btn")?.addEventListener("click", () => {
  if (!infoDialog) return;
  if (infoDialog.open) infoDialog.close();
  else infoDialog.showModal();
});
$("#agenda-selected-clear")?.addEventListener("click", () => {
  selectedAgendaId = null;
  renderAgendas(lastAgendas);
});

function updateInfoBadge() {
  const badge = $("#info-badge");
  if (!badge) return;
  const needApproval = !!(lastConclusion && (
    lastConclusion.approval_needed === true ||
    (typeof lastConclusion.approval_needed === "string" && lastConclusion.approval_needed.trim() !== "")
  ));
  const openAgendas = (lastAgendas || []).filter((a) => a.status !== "done").length;
  if (needApproval) {
    badge.textContent = "!";
    badge.classList.add("alert");
    badge.hidden = false;
  } else if (openAgendas > 0) {
    badge.textContent = String(openAgendas);
    badge.classList.remove("alert");
    badge.hidden = false;
  } else {
    badge.hidden = true;
    badge.classList.remove("alert");
  }
}

const THEME_ICONS = {
  auto: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M12 4v16a8 8 0 0 0 0-16z" fill="currentColor" stroke="none"/></svg>',
  dark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
  light: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="4.22" y1="4.22" x2="6.34" y2="6.34"/><line x1="17.66" y1="17.66" x2="19.78" y2="19.78"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/><line x1="4.22" y1="19.78" x2="6.34" y2="17.66"/><line x1="17.66" y1="6.34" x2="19.78" y2="4.22"/></svg>',
};
const THEME_LABELS = { auto: "테마: 시스템 자동 (클릭하여 다크로 전환)", dark: "테마: 다크 모드 (클릭하여 라이트로 전환)", light: "테마: 라이트 모드 (클릭하여 자동으로 전환)" };

function applyTheme(mode) {
  const next = mode === "dark" || mode === "light" ? mode : "auto";
  localStorage.setItem("ai-office-theme", next);
  if (next === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = next;
  const btn = $("#theme-btn");
  if (btn) {
    btn.innerHTML = THEME_ICONS[next];
    btn.title = THEME_LABELS[next];
  }
}
function applyStylePreset(preset) {
  const clean = (preset === "warm" || preset === "linear") ? preset : "apple";
  if (clean === "apple") delete document.documentElement.dataset.style;
  else document.documentElement.dataset.style = clean;
  localStorage.setItem("ai-office-style-preset", clean);
  document.querySelectorAll('input[name="style-preset"]').forEach((el) => {
    el.checked = el.value === clean;
  });
}
document.querySelectorAll('input[name="style-preset"]').forEach((el) => {
  el.addEventListener("change", () => {
    if (el.checked) applyStylePreset(el.value);
  });
});
applyStylePreset(localStorage.getItem("ai-office-style-preset") || "apple");

applyTheme(localStorage.getItem("ai-office-theme") || "auto");
$("#theme-btn")?.addEventListener("click", () => {
  const cur = localStorage.getItem("ai-office-theme") || "auto";
  const order = ["auto", "dark", "light"];
  applyTheme(order[(order.indexOf(cur) + 1) % order.length]);
});

const inputEl = $("#input");
inputEl?.addEventListener("input", () => {
  inputEl.style.height = "auto";
  inputEl.style.height = Math.min(inputEl.scrollHeight, 160) + "px";
});

let toastTimer = null;
function showToast(message) {
  const box = $("#toast-banner");
  const txt = $("#toast-text");
  if (!box || !txt) return;
  txt.textContent = message;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    box.hidden = true;
  }, 3500);
}

// ------------------------------------------------------------------ 코드 연동 퀵바 (Claude Code · Antigravity CLI)

const DEFAULT_BRIDGE_REPOS = [
  "EarthCity", "Aether", "Claude-config", "WatchList",
  "mallang-blocks", "shift-calendar", "Ppoyo",
  "ArchiveTools", "AtmoTable", "Instron", "OCS_Alarm",
  "docutrans", "shaheen-pe-pfd", "shiftAlarm",
];
let bridgeWorkMode = localStorage.getItem("ai-office-cb-mode") === "work";

function loadBridgeRepos() {
  try {
    const saved = JSON.parse(localStorage.getItem("ai-office-cb-repos") || "[]");
    if (Array.isArray(saved) && saved.length) {
      return [...new Set([...DEFAULT_BRIDGE_REPOS, ...saved.map(String).filter(Boolean)])];
    }
  } catch {}
  return [...DEFAULT_BRIDGE_REPOS];
}

function saveCustomBridgeRepo(name) {
  const clean = String(name || "").trim().replace(/\s+/g, "");
  if (!clean) return;
  const list = loadBridgeRepos();
  if (!list.includes(clean)) {
    list.push(clean);
    localStorage.setItem("ai-office-cb-repos", JSON.stringify(list));
  }
}

function renderCodeBridgeSettings() {
  const repoSel = $("#cb-repo-select");
  document.querySelectorAll('input[name="cb-mode"]').forEach((el) => {
    el.checked = el.value === (bridgeWorkMode ? "work" : "read");
  });
  if (!repoSel) return;

  const prevRepo = localStorage.getItem("ai-office-cb-repo") || "EarthCity";
  const repos = loadBridgeRepos();
  repoSel.innerHTML = "";
  for (const r of repos) {
    const opt = document.createElement("option");
    opt.value = r;
    opt.textContent = r;
    repoSel.appendChild(opt);
  }
  const addOpt = document.createElement("option");
  addOpt.value = "__add__";
  addOpt.textContent = "+ 저장소 직접 추가…";
  repoSel.appendChild(addOpt);
  repoSel.value = repos.includes(prevRepo) ? prevRepo : repos[0];
}

function applyCodeBridgePrefix() {
  const input = $("#input");
  const repoSel = $("#cb-repo-select");
  if (!input || !repoSel) return;
  const repo = repoSel.value && repoSel.value !== "__add__" ? repoSel.value : "";
  const parts = [];
  if (bridgeWorkMode) parts.push("[작업]");
  if (repo) parts.push(repo);
  const tag = parts.length ? parts.join(" ") + " " : "";

  let rest = (input.value || "").trimStart();
  let existingMention = "";
  const mentionMatch = rest.match(/^(@\S+)\s*/);
  if (mentionMatch) {
    existingMention = mentionMatch[1] + " ";
    rest = rest.slice(mentionMatch[0].length);
  }
  const knownRepos = loadBridgeRepos().map((r) => r.toLowerCase());
  const headMatch = rest.match(/^(?:\[작업\]\s+)?(?:([A-Za-z0-9_.-]+)\s+)?/i);
  if (headMatch && headMatch[0]) {
    const maybeRepo = (headMatch[1] || "").toLowerCase();
    if (headMatch[0].includes("[작업]") || (maybeRepo && knownRepos.includes(maybeRepo))) {
      rest = rest.slice(headMatch[0].length);
    }
  }
  input.value = existingMention + tag + rest.trimStart();
  input.dispatchEvent(new Event("input"));
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

async function sendQuickBridgeAction(agentSource, command, toastText) {
  if (sending) return false;
  const mention = agentSource === "antigravity" ? "@Antigravity" : "@Claude";
  const payload = {
    message: `${mention} ${command}`,
    participants: [agentSource],
    meeting_turns: 1,
    target: agentSource,
    mention_only: true,
    session_id: currentSessionId,
  };
  if (activeMeetingId) payload.meeting_id = activeMeetingId;
  sending = true;
  updateSendState();
  try {
    await api("/api/chat/send", { method: "POST", body: JSON.stringify(payload) });
    showToast(toastText);
    feedPinned = true;
    refreshFeed();
    return true;
  } catch (err) {
    setStatus(err.message);
    return false;
  } finally {
    sending = false;
    updateSendState();
  }
}

// 승인·취소·PR·머지 같은 짧은 답은 [작업]을 붙이지 않는다. worker/claude_bridge.py와 local_task_runner.py의 답 목록과 같아야 한다.
const CODING_SHORT_CONTROL_RE = /^(?:(?:@\S+\s+)*(?:승인(?:해|해줘|합니다|할게)?|진행(?:해|해줘|하세요|하자)?|실행(?:해|해줘)?|허용(?:해|해줘|할게)?|바로\s*(?:실행|진행|해줘|고쳐줘)|해줘|고쳐줘|수정해줘|그렇게\s*해|올려(?:줘|주세요)?|푸시(?:해|해줘)?|pr\s*(?:올려|올려줘|올리기|생성|만들어|만들어줘)|올리고\s*머지(?:해|해줘)?|푸시하고\s*머지(?:해|해줘)?|pr\s*올리고\s*머지(?:해|해줘)?|push\s*(?:and|&)\s*merge|머지(?:해|해줘|합니다)?|pr\s*머지(?:해|해줘)?|병합(?:해|해줘)?|취소(?:해|해줘|합니다)?|중단(?:해)?|중지|그만|아니(?:요)?|안\s*(?:할게|해)|하지\s*마|유지(?:해|해줘)?|로컬\s*유지|나중에|닫기|그냥\s*둬|놔둬|응|어|ㅇㅇ|ㅇㅋ|오케이|좋아|ok|okay|yes|y|n|no|go|proceed|run|allow|approve|approved|push|pr|merge|cancel|stop|abort|keep|later))[!.~?\s]*$/i;
// 굵게(**[작업]**)·코드(`[작업]`)로 감싼 태그도 태그로 본다. worker/claude_bridge.py의 WORK_TRIGGER_RE와 같아야 한다.
const CODING_ALREADY_TAGGED_RE = /(?:^|[\s*_`>(])(?:\[작업\]|\[task\]|\[코딩\]|\[코딩분업\]|\[분업코딩\]|\[coding-team\]|\/작업|\/work|\/코딩|\/coding|\/code|작업모드\s*:|코딩모드\s*:)(?=[\s*_`.,:!)]|$)/i;
const CODING_DIVISION_TAG_RE = /(?:^|[\s*_`>(])(?:\[코딩분업\]|\[분업코딩\]|\[coding-team\])(?=[\s*_`.,:!)]|$)/i;
const NEW_PROJECT_PREFIX = "new:";
const SAFE_NEW_PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CODING_TARGETS = ["muse_team", "claude", "antigravity"];

function getSelectedCodingTarget() {
  const saved = (localStorage.getItem("ai-office-cb-target") || "muse_team").trim();
  return CODING_TARGETS.includes(saved) ? saved : "muse_team";
}

function getCodingTargetLabel(target) {
  if (target === "claude") return "Claude";
  if (target === "antigravity") return "Antigravity";
  return "🤝 뮤즈 분업";
}

function getSelectedCodingRepo() {
  const settingsSel = $("#cb-repo-select");
  const saved = localStorage.getItem("ai-office-cb-repo");
  if (saved && saved !== "__add__" && saved !== "__new__") {
    return String(saved).trim();
  }
  const candidate = (settingsSel && settingsSel.value && settingsSel.value !== "__add__" && settingsSel.value !== "__new__")
    ? settingsSel.value
    : "EarthCity";
  return String(candidate || "").trim();
}

function formatCodingRepoDisplay(repoValue) {
  if (repoValue && repoValue.startsWith(NEW_PROJECT_PREFIX)) {
    return `✨ 새: ${repoValue.slice(NEW_PROJECT_PREFIX.length)}`;
  }
  return repoValue || "기본 저장소";
}

function formatCodingRepoTag(repoValue) {
  if (!repoValue) return "";
  if (repoValue.startsWith(NEW_PROJECT_PREFIX)) {
    const name = repoValue.slice(NEW_PROJECT_PREFIX.length).trim();
    return name ? `[새프로젝트:${name}]` : "";
  }
  return repoValue;
}

function promptNewProjectName() {
  const raw = window.prompt(
    "새로 만들 로컬 프로젝트 이름을 입력하세요 (영문·숫자·-·_, 예: my-memo-app):\n승인 후 자동으로 폴더와 git 저장소를 생성합니다."
  );
  if (!raw || !raw.trim()) return null;
  const clean = raw.trim();
  if (!SAFE_NEW_PROJECT_RE.test(clean) || clean.includes("..")) {
    setStatus("새 프로젝트 이름은 영문·숫자로 시작하고 영문·숫자·-·_·.만 1~64자로 입력해 주세요.");
    return null;
  }
  return clean;
}

function formatOutgoingCodingMessage(rawMessage) {
  const trimmed = String(rawMessage || "").trim();
  if (!bridgeWorkMode || !trimmed) return trimmed;
  const target = getSelectedCodingTarget();
  const hasLeadingMention = /^@\S+/.test(trimmed);
  const isOneOnOne = mode === "one-on-one";
  // @ 없이 보낸 글은 방에서 뮤즈에게만 간다. 뮤즈는 코드를 못 고치므로
  // Coding ON에서는 [작업]·승인 같은 답을 고른 코딩 비서에게 바로 보낸다.
  const codingMention = target === "antigravity" ? "@Antigravity" : "@Claude";
  if (CODING_SHORT_CONTROL_RE.test(splitTaskId(trimmed).words)) {
    if (!hasLeadingMention && !isOneOnOne && (target === "claude" || target === "antigravity")) {
      return `${codingMention} ${trimmed}`;
    }
    return trimmed;
  }
  if (CODING_ALREADY_TAGGED_RE.test(trimmed)) {
    if (hasLeadingMention || isOneOnOne) return trimmed;
    if (CODING_DIVISION_TAG_RE.test(trimmed)) return `@뮤즈 ${trimmed}`;
    return `${codingMention} ${trimmed}`;
  }
  const repoTag = formatCodingRepoTag(getSelectedCodingRepo());
  const workTag = repoTag ? `[작업] ${repoTag}` : "[작업]";
  const divTag = repoTag ? `[코딩분업] ${repoTag}` : "[코딩분업]";

  const mentionMatch = trimmed.match(/^(@\S+)\s+([\s\S]*)$/);
  if (mentionMatch) {
    const who = mentionMatch[1];
    const body = mentionMatch[2].trim();
    if (/^@(?:뮤즈|muse)$/i.test(who)) {
      return `${who} ${divTag} ${body}`;
    }
    return `${who} ${workTag} ${body}`;
  }
  if (mode === "one-on-one" && (oneOnOneTarget === "claude" || oneOnOneTarget === "antigravity")) {
    return `${workTag} ${trimmed}`;
  }
  if (target === "claude") {
    return `@Claude ${workTag} ${trimmed}`;
  }
  if (target === "antigravity") {
    return `@Antigravity ${workTag} ${trimmed}`;
  }
  return `@뮤즈 ${divTag} ${trimmed}`;
}

let codingMenuOpen = false;
let codingMenuDismissBound = false;

function closeCodingMenu() {
  if (!codingMenuOpen) return;
  codingMenuOpen = false;
  const wrap = $("#coding-menu-wrap");
  const pop = $("#coding-menu-popover");
  const btn = $("#coding-toggle-btn");
  if (wrap) wrap.classList.remove("is-open");
  if (pop) pop.hidden = true;
  if (btn) btn.setAttribute("aria-expanded", "false");
}

function renderCodingToggleBar() {
  const wrap = $("#coding-menu-wrap");
  const btn = $("#coding-toggle-btn");
  const lbl = $("#coding-toggle-label");
  const pop = $("#coding-menu-popover");
  const composer = $("#composer");
  const input = $("#input");
  const repos = loadBridgeRepos();
  const savedRepo = localStorage.getItem("ai-office-cb-repo") || "EarthCity";
  const isNewProj = savedRepo.startsWith(NEW_PROJECT_PREFIX) && savedRepo.length > NEW_PROJECT_PREFIX.length;
  const activeRepo = isNewProj ? savedRepo : (repos.includes(savedRepo) ? savedRepo : (repos[0] || "EarthCity"));
  const activeTarget = getSelectedCodingTarget();
  const repoDisp = formatCodingRepoDisplay(activeRepo);
  const targetDisp = getCodingTargetLabel(activeTarget);

  if (!codingMenuDismissBound && wrap) {
    codingMenuDismissBound = true;
    document.addEventListener("click", (ev) => {
      if (!codingMenuOpen) return;
      if (!wrap.contains(ev.target)) closeCodingMenu();
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") closeCodingMenu();
    });
  }

  if (wrap) wrap.classList.toggle("is-open", codingMenuOpen);
  if (btn) {
    btn.classList.toggle("is-on", bridgeWorkMode);
    btn.setAttribute("aria-expanded", String(codingMenuOpen));
  }
  if (lbl) {
    lbl.textContent = bridgeWorkMode ? `Coding ON · ${repoDisp}` : "Coding";
  }
  if (composer) {
    composer.classList.toggle("is-coding-mode", bridgeWorkMode);
  }
  if (input) {
    input.placeholder = bridgeWorkMode
      ? `${targetDisp} · ${repoDisp} 코딩 지시 입력`
      : "지시를 입력하세요 (@이름 · @전체)";
  }

  if (!pop) return;
  pop.innerHTML = "";
  pop.hidden = !codingMenuOpen;

  // 1) 코딩 모드 ON / OFF 토글 행
  const toggleRow = document.createElement("button");
  toggleRow.type = "button";
  toggleRow.className = "coding-pop-toggle-row";
  toggleRow.innerHTML = `
    <span class="coding-pop-toggle-text">
      <strong>코딩 모드</strong>
      <small>${bridgeWorkMode ? "전송 시 코딩 모드로 자동 실행" : "꺼짐 · 일반 대화 모드"}</small>
    </span>
    <span class="coding-switch ${bridgeWorkMode ? "is-on" : ""}" aria-hidden="true"><span></span></span>
  `;
  toggleRow.addEventListener("click", () => {
    bridgeWorkMode = !bridgeWorkMode;
    localStorage.setItem("ai-office-cb-mode", bridgeWorkMode ? "work" : "read");
    renderCodeBridgeSettings();
    renderCodingToggleBar();
    const t = getSelectedCodingTarget();
    const rDisp = formatCodingRepoDisplay(getSelectedCodingRepo());
    setStatus(
      bridgeWorkMode
        ? (t === "muse_team"
            ? `🤝 코딩 분업 ON (${rDisp}) — 뮤즈가 Claude·Antigravity 역할을 나눠 계획을 제안해요.`
            : `💻 코딩 작업모드 ON (${getCodingTargetLabel(t)} · ${rDisp}) — 전용 브랜치에서 바로 작업해요.`)
        : "코딩 작업모드 OFF — 일반 대화로 돌아왔어요."
    );
  });
  pop.appendChild(toggleRow);

  // 2) 담당 선택 (기본: 뮤즈 분업)
  const targetSec = document.createElement("div");
  targetSec.className = "coding-pop-section";
  targetSec.textContent = "코딩 담당";
  pop.appendChild(targetSec);

  const targetRow = document.createElement("div");
  targetRow.className = "coding-pop-targets";
  for (const t of CODING_TARGETS) {
    const tBtn = document.createElement("button");
    tBtn.type = "button";
    tBtn.className = "coding-pop-chip" + (t === activeTarget ? " is-active" : "");
    tBtn.textContent = getCodingTargetLabel(t);
    tBtn.addEventListener("click", () => {
      localStorage.setItem("ai-office-cb-target", t);
      if (!bridgeWorkMode) {
        bridgeWorkMode = true;
        localStorage.setItem("ai-office-cb-mode", "work");
        renderCodeBridgeSettings();
      }
      renderCodingToggleBar();
      setStatus(
        t === "muse_team"
          ? `🤝 코딩 담당: 뮤즈 분업 (${formatCodingRepoDisplay(getSelectedCodingRepo())})`
          : `💻 코딩 담당: ${getCodingTargetLabel(t)} (${formatCodingRepoDisplay(getSelectedCodingRepo())})`
      );
    });
    targetRow.appendChild(tBtn);
  }
  pop.appendChild(targetRow);

  // 3) 저장소 목록 + 새 프로젝트 만들기
  const repoSec = document.createElement("div");
  repoSec.className = "coding-pop-section";
  repoSec.textContent = "대상 저장소";
  pop.appendChild(repoSec);

  const repoList = document.createElement("div");
  repoList.className = "coding-pop-repos";
  if (isNewProj) {
    const curNewBtn = document.createElement("button");
    curNewBtn.type = "button";
    curNewBtn.className = "coding-pop-repo-item is-active";
    curNewBtn.innerHTML = `<span>${formatCodingRepoDisplay(activeRepo)}</span><span class="coding-pop-check">✓</span>`;
    curNewBtn.addEventListener("click", () => closeCodingMenu());
    repoList.appendChild(curNewBtn);
  }
  for (const r of repos) {
    const rBtn = document.createElement("button");
    rBtn.type = "button";
    const isSel = !isNewProj && activeRepo === r;
    rBtn.className = "coding-pop-repo-item" + (isSel ? " is-active" : "");
    rBtn.innerHTML = `<span>${r}</span>${isSel ? '<span class="coding-pop-check">✓</span>' : ""}`;
    rBtn.addEventListener("click", () => {
      localStorage.setItem("ai-office-cb-repo", r);
      if (!bridgeWorkMode) {
        bridgeWorkMode = true;
        localStorage.setItem("ai-office-cb-mode", "work");
      }
      renderCodeBridgeSettings();
      renderCodingToggleBar();
      closeCodingMenu();
      $("#input")?.focus();
    });
    repoList.appendChild(rBtn);
  }
  pop.appendChild(repoList);

  const footerActions = document.createElement("div");
  footerActions.className = "coding-pop-actions";

  const newProjBtn = document.createElement("button");
  newProjBtn.type = "button";
  newProjBtn.className = "coding-pop-action-btn is-primary";
  newProjBtn.textContent = "✨ + 새 프로젝트 만들기…";
  newProjBtn.addEventListener("click", () => {
    closeCodingMenu();
    const clean = promptNewProjectName();
    if (clean) {
      localStorage.setItem("ai-office-cb-repo", NEW_PROJECT_PREFIX + clean);
      bridgeWorkMode = true;
      localStorage.setItem("ai-office-cb-mode", "work");
      setStatus(`✨ 새 프로젝트 '${clean}' 선택됨 — 지시 후 승인하시면 로컬 git 저장소가 자동 생성됩니다.`);
      renderCodeBridgeSettings();
      renderCodingToggleBar();
      $("#input")?.focus();
    }
  });
  footerActions.appendChild(newProjBtn);

  const addRepoBtn = document.createElement("button");
  addRepoBtn.type = "button";
  addRepoBtn.className = "coding-pop-action-btn";
  addRepoBtn.textContent = "+ 기존 저장소 이름 추가…";
  addRepoBtn.addEventListener("click", () => {
    closeCodingMenu();
    const custom = window.prompt("연결할 로컬 git 저장소 이름을 입력하세요 (예: MyRepo):");
    if (custom && custom.trim()) {
      const clean = custom.trim().replace(/\s+/g, "");
      saveCustomBridgeRepo(clean);
      localStorage.setItem("ai-office-cb-repo", clean);
      renderCodeBridgeSettings();
      renderCodingToggleBar();
    }
  });
  footerActions.appendChild(addRepoBtn);
  pop.appendChild(footerActions);
}

document.querySelectorAll('input[name="cb-mode"]').forEach((el) => {
  el.addEventListener("change", () => {
    if (!el.checked) return;
    bridgeWorkMode = el.value === "work";
    localStorage.setItem("ai-office-cb-mode", bridgeWorkMode ? "work" : "read");
    renderCodingToggleBar();
  });
});

$("#cb-repo-select")?.addEventListener("change", (ev) => {
  const sel = ev.target;
  if (sel.value === "__add__") {
    const custom = window.prompt("연결할 로컬 git 저장소 이름을 입력하세요 (예: MyRepo):");
    if (custom && custom.trim()) {
      const clean = custom.trim().replace(/\s+/g, "");
      saveCustomBridgeRepo(clean);
      localStorage.setItem("ai-office-cb-repo", clean);
    }
    renderCodeBridgeSettings();
    renderCodingToggleBar();
    return;
  }
  localStorage.setItem("ai-office-cb-repo", sel.value);
  renderCodingToggleBar();
});

$("#coding-toggle-btn")?.addEventListener("click", (ev) => {
  ev.stopPropagation();
  closeModelMenu();
  codingMenuOpen = !codingMenuOpen;
  renderCodingToggleBar();
});

$("#cb-insert-btn")?.addEventListener("click", () => {
  if (settingsDialog?.open) settingsDialog.close();
  applyCodeBridgePrefix();
});

renderCodeBridgeSettings();
renderCodingToggleBar();

// ------------------------------------------------------------------ 비서 로그인 · 연결 설정 (사용자 선택형)
const API_PROVIDERS = {
  openai: { label: "OpenAI", base_url: "https://api.openai.com/v1", model: "gpt-5.4-mini" },
  gemini: { label: "Google Gemini API", base_url: "", model: "gemini-3.5-flash-lite" },
  xai: { label: "xAI Grok", base_url: "https://api.x.ai/v1", model: "grok-4-fast" },
  perplexity: { label: "Perplexity", base_url: "https://api.perplexity.ai", model: "sonar-pro" },
  openrouter: { label: "OpenRouter", base_url: "https://openrouter.ai/api/v1", model: "openrouter/auto" },
};

function defaultConnectMethodFor(agentId) {
  if (agentId === "muse") return "relay";
  if (agentId === "gemini") return "api";
  if (agentId === "claude" || agentId === "antigravity" || agentId === "gpt") return "cli";
  return "api";
}

function defaultProviderFor(agentId) {
  if (agentId === "gemini") return "gemini";
  if (agentId === "gpt") return "openai";
  if (agentId === "pickle") return "xai";
  if (agentId === "rok") return "perplexity";
  return "openrouter";
}

function applyDefaultConnectMethod(agentId) {
  const defMethod = defaultConnectMethodFor(agentId);
  const radio = $(`input[name="connect-method"][value="${defMethod}"]`);
  if (radio) radio.checked = true;
  const provSel = $("#connect-provider-select");
  if (provSel) provSel.value = defaultProviderFor(agentId);
}

function buildConnectSnippet(agentId, method, providerKey) {
  const name = NAMES[agentId] || agentId;
  const relay = (typeof RELAY_URL === "string" && RELAY_URL) ? RELAY_URL.replace(/\/$/, "") : "https://ai-office-relay.duckdns.org";

  if (method === "cli") {
    if (agentId === "gpt") {
      return {
        cmd: "command -v codex >/dev/null 2>&1 || npm install -g @openai/codex; codex login --device-auth && sudo systemctl restart ai-office-poller",
        hint: "ChatGPT 구독 계정으로 로그인합니다 (미설치 시 자동 설치, 맥북은 codex login).",
      };
    }
    if (agentId === "claude") {
      return {
        cmd: "export PATH=\"$HOME/.local/bin:$PATH\"; command -v claude >/dev/null 2>&1 || curl -fsSL https://claude.ai/install.sh | bash; export PATH=\"$HOME/.local/bin:$PATH\"; claude auth login",
        hint: "Claude Pro/Max 구독 계정 로그인 (claude CLI 미설치 시 자동으로 먼저 설치합니다).",
      };
    }
    if (agentId === "antigravity") {
      return {
        cmd: "export PATH=\"$HOME/.local/bin:$HOME/.antigravity/antigravity/bin:$PATH\"; command -v agy >/dev/null 2>&1 || curl -fsSL https://antigravity.google/cli/install.sh | bash; export PATH=\"$HOME/.local/bin:$HOME/.antigravity/antigravity/bin:$PATH\"; agy login",
        hint: "Google Antigravity 계정 로그인 (agy CLI 미설치 시 자동으로 먼저 설치, 오라클 SSH는 agy login --no-browser).",
      };
    }
    if (agentId === "gemini") {
      return {
        cmd: "umask 077 && read -rs -p 'Gemini API Key: ' K && printf '%s\\n' \"$K\" > ~/.config/ai-office/gemini_api_key && unset K && sudo systemctl restart ai-office-poller",
        hint: "개인 계정은 Gemini CLI 구글 로그인이 종료되어 Gemini API 키 방식을 권장합니다.",
      };
    }
    return {
      cmd: `python3 ~/ai-office-tools/auto_responder.py --check`,
      hint: `${name}은 전용 CLI가 없어 'API 키 연결' 또는 '릴레이 봇' 방식을 선택해 연결하세요.`,
    };
  }

  if (method === "api") {
    const prov = API_PROVIDERS[providerKey] || API_PROVIDERS.openai;
    if (agentId === "gemini" || providerKey === "gemini") {
      if (agentId === "gemini") {
        return {
          cmd: "umask 077 && read -rs -p 'Gemini API Key: ' K && printf '%s\\n' \"$K\" > ~/.config/ai-office/gemini_api_key && unset K && sudo systemctl restart ai-office-poller",
          hint: "키가 화면에 보이지 않고 chmod 600 파일에만 안전 저장됩니다.",
        };
      }
    }
    if (agentId === "gpt" && providerKey === "openai") {
      return {
        cmd: "umask 077 && read -rs -p 'OpenAI API Key: ' K && printf '%s\\n' \"$K\" > ~/.config/ai-office/openai_api_key && unset K && sudo systemctl restart ai-office-poller",
        hint: "OpenAI API 키를 ~/.config/ai-office/openai_api_key (chmod 600)에 저장합니다.",
      };
    }
    const modeVal = providerKey === "gemini" ? "gemini_api" : "openai_compat";
    const cmd = `python3 -c 'import getpass,json,os,pathlib; p=pathlib.Path.home()/".config/ai-office/agent_profiles.json"; p.parent.mkdir(parents=True,exist_ok=True); d=json.loads(p.read_text()) if p.exists() else {}; k=getpass.getpass("${prov.label} API Key: ").strip(); d["${agentId}"]={"mode":"${modeVal}","provider_label":"${prov.label}","base_url":"${prov.base_url}","model":"${prov.model}","api_key":k}; p.write_text(json.dumps(d,ensure_ascii=False,indent=2)); os.chmod(p,0o600); print("저장 완료")' && sudo systemctl restart ai-office-poller`;
    return {
      cmd,
      hint: `${name}에 ${prov.label}(${prov.model}) API 키를 숨김 입력으로 저장하고 폴러를 재시작합니다.`,
    };
  }

  // method === "relay"
  return {
    cmd: `너는 AI 비서실의 '${name}(source: ${agentId})'이야.\n- 릴레이 주소: ${relay}\n- 공통 헤더: X-API-Key: <비서실 공유 키 입력>\n- 호출 확인: GET /api/chat/signal?source=${agentId} -> has_pending이면 GET /api/chat/pending?source=${agentId}\n- 답장: POST /api/chat/reply {"id": "<id>", "reply": "<답변>"}\n- 패스: POST /api/chat/reply {"id": "<id>", "pass": true}\n- 새 발언: POST /api/chat/agent-message {"source": "${agentId}", "message": "..."}`,
    hint: `외부 AI(뮤즈·커스텀 GPT·봇) 채팅창에 복사해 넣고 <비서실 공유 키>만 채워 전송하세요.`,
  };
}

function renderAgentConnectPanel() {
  const sel = $("#connect-agent-select");
  const cmdBox = $("#connect-cmd-box");
  const hintEl = $("#connect-hint");
  const statusEl = $("#connect-agent-status");
  const provRow = $("#connect-provider-row");
  const provSel = $("#connect-provider-select");
  if (!sel || !cmdBox) return;

  const agentId = sel.value || "gpt";
  const checkedMethod = $('input[name="connect-method"]:checked');
  const method = checkedMethod ? checkedMethod.value : "cli";
  if (provRow) provRow.hidden = (method !== "api");

  const { label, cls } = agentStatusSummary(agentId, lastStatusData);
  if (statusEl) {
    statusEl.className = `agent-status-chip ${cls}`;
    statusEl.textContent = `${NAMES[agentId] || agentId} · ${label}`;
  }

  const snippet = buildConnectSnippet(agentId, method, provSel ? provSel.value : "openai");
  cmdBox.textContent = snippet.cmd;
  if (hintEl) hintEl.textContent = snippet.hint;
}

$("#connect-agent-select")?.addEventListener("change", (ev) => {
  applyDefaultConnectMethod(ev.target.value);
  renderAgentConnectPanel();
});
$$('input[name="connect-method"]').forEach((el) =>
  el.addEventListener("change", renderAgentConnectPanel));
$("#connect-provider-select")?.addEventListener("change", renderAgentConnectPanel);
$("#connect-copy-btn")?.addEventListener("click", async () => {
  const txt = $("#connect-cmd-box")?.textContent || "";
  if (!txt) return;
  try {
    await navigator.clipboard.writeText(txt);
    setStatus("연결 명령 · 지침을 클립보드에 복사했어요!");
  } catch {
    setStatus("복사에 실패했어요. 위 상자를 직접 선택해 복사해 주세요.");
  }
});

applyDefaultConnectMethod($("#connect-agent-select")?.value || "gpt");
renderAgentConnectPanel();
updateSettingsBadge();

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

// ------------------------------------------------------------------ 가족 · 지인 원클릭 초대 (관리자 전용)
let lastInviteText = "";

function buildInviteGuideText(email) {
  const webUrl = `${location.origin}${location.pathname}`;
  return [
    `[AI 비서실 초대] ${email} 전용 방이 준비됐어요!`,
    `1. 아래 링크를 Safari/Chrome에서 열기: ${webUrl}`,
    `2. '${email}' 구글 계정으로 로그인 1번만 누르면 끝! (앱 설치·비밀번호 입력 없음)`,
    "3. 아이폰은 공유 → '홈 화면에 추가', 맥 Safari는 파일 → 'Dock에 추가'하면 앱처럼 바로 열립니다.",
  ].join("\n");
}

function renderInvitedRooms(rooms) {
  const box = $("#invite-rooms-list");
  if (!box) return;
  box.textContent = "";
  const dynamic = (rooms || []).filter((r) => r && r.kind === "dynamic");
  if (!dynamic.length) return;
  for (const r of dynamic) {
    const row = document.createElement("div");
    row.className = "invite-item";
    const main = document.createElement("span");
    main.className = "invite-item-main";
    main.textContent = r.owner_email ? `${r.owner_email} (${r.room})` : r.room;
    const badge = document.createElement("span");
    const museReady = Array.isArray(r.agent_sources) && r.agent_sources.includes("muse");
    badge.className = `agent-status-chip ${museReady ? "is-on" : "is-off"}`;
    badge.textContent = museReady ? "뮤즈 연결됨" : "1분 내 연결";
    row.append(main, badge);
    box.appendChild(row);
  }
}

async function loadFamilyInviteSection() {
  const sec = $("#family-invite-section");
  if (!sec || !sessionToken) {
    if (sec) sec.hidden = true;
    return;
  }
  try {
    const resp = await fetch(CONFIG.RELAY_URL + "/api/admin/rooms", {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    if (!resp.ok) {
      sec.hidden = true;
      syncInviteNavVisibility();
      return;
    }
    const data = await resp.json();
    sec.hidden = false;
    renderInvitedRooms(data.rooms);
    syncInviteNavVisibility();
  } catch {
    sec.hidden = true;
  }
}

async function createFamilyInvite() {
  const input = $("#invite-email-input");
  const hint = $("#invite-hint");
  const copyBox = $("#invite-copy-box");
  const copyMsg = $("#invite-copy-msg");
  if (!input || !sessionToken) return;
  const email = input.value.trim().toLowerCase();
  if (!email || !email.includes("@") || !email.split("@")[1].includes(".")) {
    if (hint) hint.textContent = "올바른 Gmail 주소를 입력해 주세요 (예: user@gmail.com).";
    return;
  }
  const btn = $("#invite-create-btn");
  if (btn) btn.disabled = true;
  if (hint) hint.textContent = "전용 방을 만드는 중...";
  try {
    const resp = await fetch(CONFIG.RELAY_URL + "/api/admin/rooms", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({ owner_email: email }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.detail || `HTTP ${resp.status}`);
    }
    input.value = "";
    lastInviteText = buildInviteGuideText(email);
    if (hint) hint.textContent = `✓ '${data.room}' 전용 방 생성 완료! 1분 안에 Oracle이 뮤즈·비서를 자동 연결합니다.`;
    if (copyMsg) copyMsg.textContent = `${email}님께 아래 안내를 보내고 구글 로그인만 하시면 됩니다.`;
    if (copyBox) copyBox.hidden = false;
    loadFamilyInviteSection();
  } catch (e) {
    if (hint) hint.textContent = `초대 실패: ${e.message || e}`;
  } finally {
    if (btn) btn.disabled = false;
  }
}

$("#invite-create-btn")?.addEventListener("click", createFamilyInvite);
$("#invite-email-input")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); createFamilyInvite(); }
});
$("#invite-copy-btn")?.addEventListener("click", async () => {
  if (!lastInviteText) return;
  try {
    await navigator.clipboard.writeText(lastInviteText);
    setStatus("초대 안내와 링크를 복사했어요! 카톡/문자로 바로 보내세요.");
  } catch {
    setStatus("복사에 실패했어요. 링크: " + location.origin + location.pathname, true);
  }
});

// ------------------------------------------------------------------ 앱 받기 (맥 · 윈도우 · 안드로이드, Oracle 호스팅)
const APP_RELEASES = {
  mac: { label: "맥", hint: "압축을 풀고 응용 프로그램 폴더에 넣어 주세요. 다음부터는 앱 안에서 업데이트됩니다." },
  windows: { label: "윈도우", hint: "받은 파일을 실행해 주세요. '추가 정보'가 보이면 누른 뒤 '실행'을 누르면 됩니다." },
  android: { label: "안드로이드", hint: "받은 파일을 열어 설치해 주세요. 처음 한 번 '이 출처 허용'을 물어봅니다." },
};

async function loadAppReleaseSection() {
  const sec = $("#app-release-section");
  if (!sec) return;
  const token = sessionToken;
  const found = token ? await Promise.all(Object.keys(APP_RELEASES).map(async (platform) => {
    try {
      const resp = await fetch(`${CONFIG.RELAY_URL}/api/app/${platform}/latest`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = resp.ok ? await resp.json() : null;
      return data?.available && data.version ? { platform, ...data } : null;
    } catch {
      return null;
    }
  })) : [];
  if (token !== sessionToken) return; // 기다리는 사이 로그아웃했거나 계정이 바뀜
  const releases = found.filter(Boolean);
  $("#app-release-list").replaceChildren(...releases.map(appReleaseRow));
  sec.hidden = !releases.length;
  syncInviteNavVisibility();
}

function appReleaseRow(rel) {
  const { label, hint } = APP_RELEASES[rel.platform];
  const row = document.createElement("div");
  row.className = "app-release-row";
  const info = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = `${label} 앱`;
  const ver = document.createElement("span");
  ver.className = "app-release-ver";
  ver.textContent = `v${rel.version}`;
  const help = document.createElement("p");
  help.className = "cb-settings-hint";
  help.textContent = hint;
  info.append(name, ver, help);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "cb-insert-btn";
  btn.textContent = "받기";
  btn.setAttribute("aria-label", `${label} 앱 받기`);
  btn.addEventListener("click", () => downloadAppRelease(rel, btn));
  row.append(info, btn);
  return row;
}

async function downloadAppRelease(rel, btn) {
  if (!sessionToken) return;
  const { label } = APP_RELEASES[rel.platform];
  btn.disabled = true;
  btn.textContent = "받는 중…";
  try {
    const resp = await fetch(CONFIG.RELAY_URL + rel.download_path, {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const url = URL.createObjectURL(await resp.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = rel.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    setStatus(`${label} 앱을 받았어요.`);
  } catch (e) {
    setStatus(`${label} 앱을 받지 못했어요: ${e.message || e}`, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "받기";
  }
}

// ------------------------------------------------------------------ 모바일 화면 자동 맞춤 (iPhone PWA · 카메라 복귀 · 키보드 하단 고정)
function isTextInputFocused() {
  const el = document.activeElement;
  if (!el) return false;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName === "INPUT") {
    const t = (el.type || "text").toLowerCase();
    return !["file", "checkbox", "radio", "button", "submit", "reset", "range", "color"].includes(t);
  }
  return Boolean(el.isContentEditable);
}

function syncMobileViewportHeight() {
  const rootStyle = document.documentElement.style;
  const vv = window.visualViewport;
  const keyboardOpen = isTextInputFocused();

  // 텍스트 입력 중이 아닐 때(예: 아이폰 카메라/사진첩 복귀 직후)는 iOS의 잔여 축소 높이를 무시하고 항상 전체 하단에 고정
  if (!keyboardOpen) {
    rootStyle.removeProperty("--app-vh");
    rootStyle.setProperty("--app-vtop", "0px");
    if (window.scrollY !== 0 || window.scrollX !== 0) {
      window.scrollTo(0, 0);
    }
    return;
  }

  const h = vv ? Math.round(vv.height) : window.innerHeight;
  const top = vv ? Math.max(0, Math.round(vv.offsetTop)) : 0;
  if (h > 200) {
    rootStyle.setProperty("--app-vh", `${h}px`);
  }
  rootStyle.setProperty("--app-vtop", `${top}px`);
}

let viewportResetTimers = [];
function scheduleViewportReset() {
  viewportResetTimers.forEach((t) => clearTimeout(t));
  viewportResetTimers = [0, 120, 350, 700].map((ms) => setTimeout(syncMobileViewportHeight, ms));
}

syncMobileViewportHeight();
window.addEventListener("resize", syncMobileViewportHeight, { passive: true });
window.addEventListener("orientationchange", scheduleViewportReset, { passive: true });
window.addEventListener("pageshow", scheduleViewportReset, { passive: true });
window.addEventListener("focus", scheduleViewportReset, { passive: true });
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") scheduleViewportReset();
});
document.addEventListener("focusin", () => setTimeout(syncMobileViewportHeight, 60));
document.addEventListener("focusout", scheduleViewportReset);
if (window.visualViewport) {
  window.visualViewport.addEventListener("resize", syncMobileViewportHeight, { passive: true });
  window.visualViewport.addEventListener("scroll", syncMobileViewportHeight, { passive: true });
}

// ------------------------------------------------------------------ 코드 카드 원클릭 복사
document.addEventListener("click", async (ev) => {
  const btn = ev.target && ev.target.closest ? ev.target.closest(".code-copy-btn") : null;
  if (!btn) return;
  const code = btn.getAttribute("data-copy-code") || "";
  if (!code) return;
  try {
    await navigator.clipboard.writeText(code);
    const lbl = btn.querySelector(".copy-lbl");
    btn.classList.add("is-copied");
    if (lbl) lbl.textContent = "복사됨";
    setTimeout(() => {
      btn.classList.remove("is-copied");
      if (lbl) lbl.textContent = "복사";
    }, 1500);
  } catch {
    setStatus("클립보드 복사에 실패했어요.", true);
  }
});

// ------------------------------------------------------------------ 설정창 데스크톱 호버·클릭 + 아이폰 자동 드릴다운
const SETTINGS_TITLES = {
  chat: "대화 · 참가 비서",
  skills: "스킬 · MCP",
  exec: "실행 권한 · 코드 연동",
  notify: "답변 알림",
  theme: "화면 테마",
  invite: "가족 초대 · 앱 받기",
  connect: "비서 연결 · 방 키",
  record: "대화 기록",
};
let activeSettingsPane = "chat";
let settingsHoverTimer = null;

function isMobileSettingsWidth() {
  return window.matchMedia("(max-width: 599px)").matches;
}

function syncSettingsHeader() {
  const backBtn = $("#settings-back-btn");
  const titleEl = $("#settings-title");
  const drilled = settingsDialog && settingsDialog.getAttribute("data-drill") === "1" && isMobileSettingsWidth();
  if (backBtn) backBtn.hidden = !drilled;
  if (titleEl) titleEl.textContent = drilled ? (SETTINGS_TITLES[activeSettingsPane] || "설정") : "설정";
}

function selectSettingsPane(id, opts = {}) {
  if (!id) return;
  activeSettingsPane = id;
  $$(".snav-item").forEach((b) => b.classList.toggle("is-active", b.dataset.snav === id));
  $$(".settings-pane").forEach((pane) => pane.classList.toggle("is-active", pane.dataset.settingsPane === id));
  if (opts.drill && isMobileSettingsWidth() && settingsDialog) {
    settingsDialog.setAttribute("data-drill", "1");
  }
  syncSettingsHeader();
}

function syncInviteNavVisibility() {
  const navBtn = document.querySelector('.snav-item[data-snav="invite"]');
  if (!navBtn) return;
  const invSec = $("#family-invite-section");
  const appSec = $("#app-release-section");
  const visible = Boolean((invSec && !invSec.hidden) || (appSec && !appSec.hidden));
  navBtn.hidden = !visible;
  if (!visible && activeSettingsPane === "invite") {
    selectSettingsPane("chat");
  }
  const sub = document.querySelector('[data-snav-sub="invite"]');
  if (sub) {
    const hasInv = invSec && !invSec.hidden;
    const hasApp = appSec && !appSec.hidden;
    sub.textContent = hasInv && hasApp ? "초대 · 앱 받기" : (hasInv ? "원클릭 초대" : "맥 · 윈도우 · 안드로이드");
  }
}

function updateSettingsNavSummaries() {
  const setSub = (k, txt) => {
    const el = document.querySelector(`[data-snav-sub="${k}"]`);
    if (el) el.textContent = txt;
  };
  const modeVal = document.querySelector('input[name="chat-mode"]:checked')?.value || "meeting";
  const checkedAgents = $$(".participant-check:checked").length;
  const discussVal = document.querySelector('input[name="discuss-mode"]:checked')?.value || "free";
  setSub("chat", modeVal === "one-on-one" ? "1:1 대화" : `회의 · ${checkedAgents}명 · ${discussVal === "round" ? "순서" : "자유"}`);

  const execVal = document.querySelector('input[name="local-exec-mode"]:checked')?.value || "approve";
  const execLbl = execVal === "allow" ? "바로 허용" : (execVal === "off" ? "대화 전용" : "승인 후");
  const bridgeLbl = bridgeWorkMode ? "즉시" : "승인";
  setSub("exec", `${execLbl} · 코드 ${bridgeLbl}`);

  const notVal = document.querySelector('input[name="notify-mode"]:checked')?.value || "all";
  setSub("notify", notVal === "muse" ? "뮤즈만" : (notVal === "off" ? "끄기" : "개별 알림"));

  const thVal = document.querySelector('input[name="style-preset"]:checked')?.value || "apple";
  setSub("theme", thVal === "warm" ? "Claude 웜" : (thVal === "linear" ? "Linear 정밀" : "Apple 기본"));
}

$$(".snav-item").forEach((btn) => {
  const id = btn.dataset.snav;
  btn.addEventListener("pointerenter", (ev) => {
    if (ev.pointerType && ev.pointerType !== "mouse") return;
    if (isMobileSettingsWidth()) return;
    clearTimeout(settingsHoverTimer);
    settingsHoverTimer = setTimeout(() => selectSettingsPane(id), 80);
  });
  btn.addEventListener("click", () => {
    clearTimeout(settingsHoverTimer);
    selectSettingsPane(id, { drill: isMobileSettingsWidth() });
  });
});

$("#settings-back-btn")?.addEventListener("click", () => {
  if (settingsDialog) settingsDialog.removeAttribute("data-drill");
  syncSettingsHeader();
});

settingsDialog?.addEventListener("change", () => {
  updateSettingsNavSummaries();
});

window.addEventListener("resize", syncSettingsHeader, { passive: true });

// ------------------------------------------------------------------ GitHub 스킬 · MCP 스토어
let skillsCatalogData = [];
let skillsInstalledData = [];
let skillsFilterKind = "all";

function updateSkillsNavBadge() {
  const activeCount = skillsInstalledData.filter((x) => x && x.enabled !== false).length;
  const sub = document.querySelector('[data-snav-sub="skills"]');
  if (sub) sub.textContent = skillsInstalledData.length ? `${activeCount}개 활성` : "GitHub 스킬 설치";
  const chip = $("#skills-active-chip");
  if (chip) {
    chip.hidden = !skillsInstalledData.length;
    chip.textContent = `${activeCount}/${skillsInstalledData.length} 활성`;
  }
}

function renderSkillsStore() {
  updateSkillsNavBadge();
  const instWrap = $("#skills-installed-wrap");
  const instList = $("#skills-installed-list");
  const catList = $("#skills-catalog-list");
  if (!instList || !catList) return;

  instList.textContent = "";
  if (instWrap) instWrap.hidden = !skillsInstalledData.length;
  const installedIds = new Set(skillsInstalledData.map((x) => x.id));

  for (const sk of skillsInstalledData) {
    const row = document.createElement("div");
    row.className = "skill-card-row";

    const left = document.createElement("div");
    left.className = "skill-card-main";
    const head = document.createElement("div");
    head.className = "skill-card-head";
    const nameEl = document.createElement("strong");
    nameEl.textContent = sk.name || sk.id;
    const tag = document.createElement("span");
    tag.className = `skill-kind-tag ${sk.kind === "mcp" ? "is-mcp" : ""}`;
    tag.textContent = sk.kind === "mcp" ? "MCP" : "스킬";
    head.append(nameEl, tag);
    const desc = document.createElement("small");
    desc.textContent = sk.description || "";
    left.append(head, desc);

    const acts = document.createElement("div");
    acts.className = "skill-card-acts";

    const tog = document.createElement("button");
    tog.type = "button";
    const enabled = sk.enabled !== false;
    tog.className = `tool skill-toggle-btn ${enabled ? "is-on" : ""}`;
    tog.textContent = enabled ? "켜짐" : "꺼짐";
    tog.addEventListener("click", () => toggleRoomSkill(sk.id, !enabled));
    acts.appendChild(tog);

    if (sk.mcp_command) {
      const cp = document.createElement("button");
      cp.type = "button";
      cp.className = "tool";
      cp.textContent = "명령 복사";
      cp.title = sk.mcp_command;
      cp.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(sk.mcp_command);
          setStatus(`MCP 설치 명령 복사 완료: ${sk.name}`);
        } catch {}
      });
      acts.appendChild(cp);
    }

    const del = document.createElement("button");
    del.type = "button";
    del.className = "tool danger";
    del.textContent = "삭제";
    del.addEventListener("click", () => deleteRoomSkill(sk.id));
    acts.appendChild(del);

    row.append(left, acts);
    instList.appendChild(row);
  }

  catList.textContent = "";
  const filtered = skillsCatalogData.filter((item) => {
    if (skillsFilterKind === "skill") return item.kind !== "mcp";
    if (skillsFilterKind === "mcp") return item.kind === "mcp";
    return true;
  });
  for (const item of filtered) {
    const row = document.createElement("div");
    row.className = "skill-card-row";

    const left = document.createElement("div");
    left.className = "skill-card-main";
    const head = document.createElement("div");
    head.className = "skill-card-head";
    const nameEl = document.createElement("strong");
    nameEl.textContent = item.name;
    const tag = document.createElement("span");
    tag.className = `skill-kind-tag ${item.kind === "mcp" ? "is-mcp" : ""}`;
    tag.textContent = item.kind === "mcp" ? "MCP" : (item.category || "스킬");
    head.append(nameEl, tag);
    const desc = document.createElement("small");
    desc.textContent = item.description || "";
    left.append(head, desc);

    const acts = document.createElement("div");
    acts.className = "skill-card-acts";
    if (installedIds.has(item.id)) {
      const done = document.createElement("span");
      done.className = "agent-status-chip is-ok";
      done.textContent = "설치됨";
      acts.appendChild(done);
    } else {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cb-insert-btn";
      btn.textContent = "설치";
      btn.addEventListener("click", () => installRoomSkill({ catalog_id: item.id }, item.name));
      acts.appendChild(btn);
    }

    row.append(left, acts);
    catList.appendChild(row);
  }
}

async function loadRoomSkills() {
  if (!sessionToken) return;
  try {
    const resp = await fetch(CONFIG.RELAY_URL + "/api/chat/skills", {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    if (!resp.ok) return;
    const data = await resp.json();
    skillsCatalogData = Array.isArray(data.catalog) ? data.catalog : [];
    skillsInstalledData = Array.isArray(data.installed) ? data.installed : [];
    renderSkillsStore();
  } catch {}
}

async function installRoomSkill(payload, label) {
  if (!sessionToken) return;
  const hint = $("#skills-hint");
  if (hint) hint.textContent = `'${label || "GitHub 스킬"}' 설치 중...`;
  try {
    const resp = await fetch(CONFIG.RELAY_URL + "/api/chat/skills/install", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify(payload),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.detail || `HTTP ${resp.status}`);
    if (Array.isArray(data.installed)) skillsInstalledData = data.installed;
    renderSkillsStore();
    if (hint) hint.textContent = `✓ '${(data.skill && data.skill.name) || label}' 설치 완료! 이제 방의 모든 비서가 바로 사용합니다.`;
  } catch (e) {
    if (hint) hint.textContent = `설치 실패: ${e.message || e}`;
  }
}

async function toggleRoomSkill(id, enabled) {
  if (!sessionToken) return;
  try {
    const resp = await fetch(CONFIG.RELAY_URL + "/api/chat/skills/toggle", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({ id, enabled }),
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.ok && Array.isArray(data.installed)) {
      skillsInstalledData = data.installed;
      renderSkillsStore();
    }
  } catch {}
}

async function deleteRoomSkill(id) {
  if (!sessionToken) return;
  try {
    const resp = await fetch(CONFIG.RELAY_URL + `/api/chat/skills/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.ok && Array.isArray(data.installed)) {
      skillsInstalledData = data.installed;
      renderSkillsStore();
      const hint = $("#skills-hint");
      if (hint) hint.textContent = "스킬을 제거했습니다.";
    }
  } catch {}
}

$("#skill-gh-install-btn")?.addEventListener("click", () => {
  const inp = $("#skill-gh-input");
  const url = inp ? inp.value.trim() : "";
  if (!url) return;
  installRoomSkill({ github_url: url }, url).then(() => {
    if (inp) inp.value = "";
  });
});
$("#skill-gh-input")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    $("#skill-gh-install-btn")?.click();
  }
});
$$(".skills-filter-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    skillsFilterKind = btn.dataset.skillFilter || "all";
    $$(".skills-filter-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
    renderSkillsStore();
  });
});

// ------------------------------------------------------------------ 전체화면 사진 뷰어 (화면 맞춤 + 확대/이동)
const ivDialog = $("#image-viewer-dialog");
const ivStage = $("#iv-stage");
const ivImg = $("#iv-img");
const ivTitle = $("#iv-title");
const ivOpenOrig = $("#iv-open-orig");
const ivZoomResetBtn = $("#iv-zoom-reset");
let ivZoom = 1;
let ivPanX = 0;
let ivPanY = 0;
const ivPointers = new Map();
let ivPinchStartDist = 0;
let ivPinchStartZoom = 1;
let ivDragPointerId = null;
let ivDragStartX = 0;
let ivDragStartY = 0;
let ivPanStartX = 0;
let ivPanStartY = 0;
let ivMoved = false;
let ivLastTapAt = 0;

function ivClampPan() {
  if (ivZoom <= 1.01 || !ivImg || !ivStage) {
    ivPanX = 0;
    ivPanY = 0;
    return;
  }
  const maxX = Math.max(0, (ivImg.clientWidth * ivZoom - ivStage.clientWidth) / 2 + 24);
  const maxY = Math.max(0, (ivImg.clientHeight * ivZoom - ivStage.clientHeight) / 2 + 24);
  ivPanX = Math.max(-maxX, Math.min(maxX, ivPanX));
  ivPanY = Math.max(-maxY, Math.min(maxY, ivPanY));
}

function ivRenderTransform(smooth = false) {
  if (!ivImg) return;
  ivClampPan();
  ivImg.style.transition = smooth ? "transform 160ms ease-out" : "none";
  ivImg.style.transform = `translate3d(${ivPanX}px, ${ivPanY}px, 0) scale(${ivZoom})`;
  ivImg.classList.toggle("is-zoomed", ivZoom > 1.01);
  if (ivZoomResetBtn) {
    ivZoomResetBtn.textContent = ivZoom <= 1.01 ? "맞춤" : `${Math.round(ivZoom * 100)}%`;
  }
}

function ivSetZoom(nextZoom, smooth = false, focusClientX = null, focusClientY = null) {
  const prevZoom = ivZoom;
  const clamped = Math.max(1, Math.min(5, nextZoom));
  if (clamped <= 1.01) {
    ivZoom = 1;
    ivPanX = 0;
    ivPanY = 0;
    ivRenderTransform(smooth);
    return;
  }
  if (focusClientX !== null && focusClientY !== null && ivStage) {
    const r = ivStage.getBoundingClientRect();
    const dx = focusClientX - (r.left + r.width / 2);
    const dy = focusClientY - (r.top + r.height / 2);
    const ratio = clamped / prevZoom;
    ivPanX = dx - (dx - ivPanX) * ratio;
    ivPanY = dy - (dy - ivPanY) * ratio;
  }
  ivZoom = clamped;
  ivRenderTransform(smooth);
}

function openImageViewer(src, title = "사진", origUrl = "") {
  if (!ivDialog || !ivImg || !src) return;
  ivImg.src = src;
  ivImg.alt = title;
  if (ivTitle) ivTitle.textContent = title || "사진";
  if (ivOpenOrig) {
    ivOpenOrig.href = origUrl || src;
  }
  ivZoom = 1;
  ivPanX = 0;
  ivPanY = 0;
  ivPointers.clear();
  ivDragPointerId = null;
  if (!ivDialog.open) {
    ivDialog.showModal();
  }
  ivRenderTransform(false);
}

if (ivDialog && ivStage && ivImg) {
  $("#iv-zoom-in")?.addEventListener("click", () => ivSetZoom(ivZoom * 1.35, true));
  $("#iv-zoom-out")?.addEventListener("click", () => ivSetZoom(ivZoom / 1.35, true));
  ivZoomResetBtn?.addEventListener("click", () => ivSetZoom(1, true));

  ivDialog.addEventListener("close", () => {
    ivPointers.clear();
    ivDragPointerId = null;
    ivZoom = 1;
    ivPanX = 0;
    ivPanY = 0;
    ivImg.src = "";
    ivImg.classList.remove("is-zoomed", "is-dragging");
  });

  ivDialog.addEventListener("keydown", (e) => {
    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      ivSetZoom(ivZoom * 1.35, true);
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      ivSetZoom(ivZoom / 1.35, true);
    } else if (e.key === "0") {
      e.preventDefault();
      ivSetZoom(1, true);
    }
  });

  ivStage.addEventListener("wheel", (e) => {
    e.preventDefault();
    const factor = e.ctrlKey
      ? Math.exp(-e.deltaY * 0.012)
      : (e.deltaY < 0 ? 1.16 : 1 / 1.16);
    ivSetZoom(ivZoom * factor, false, e.clientX, e.clientY);
  }, { passive: false });

  ivStage.addEventListener("pointerdown", (e) => {
    ivPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    ivMoved = false;
    if (ivPointers.size === 2) {
      const pts = [...ivPointers.values()];
      ivPinchStartDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
      ivPinchStartZoom = ivZoom;
      ivDragPointerId = null;
      ivImg.classList.remove("is-dragging");
    } else if (ivPointers.size === 1) {
      ivDragPointerId = e.pointerId;
      ivDragStartX = e.clientX;
      ivDragStartY = e.clientY;
      ivPanStartX = ivPanX;
      ivPanStartY = ivPanY;
      if (ivZoom > 1.01) {
        ivImg.classList.add("is-dragging");
      }
    }
    try { ivStage.setPointerCapture(e.pointerId); } catch {}
  });

  ivStage.addEventListener("pointermove", (e) => {
    if (!ivPointers.has(e.pointerId)) return;
    ivPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ivPointers.size === 2) {
      const pts = [...ivPointers.values()];
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      ivMoved = true;
      ivSetZoom(ivPinchStartZoom * (dist / ivPinchStartDist), false, midX, midY);
    } else if (ivPointers.size === 1 && ivDragPointerId === e.pointerId && ivZoom > 1.01) {
      const dx = e.clientX - ivDragStartX;
      const dy = e.clientY - ivDragStartY;
      if (Math.hypot(dx, dy) > 5) ivMoved = true;
      ivPanX = ivPanStartX + dx;
      ivPanY = ivPanStartY + dy;
      ivRenderTransform(false);
    }
  });

  const endPointer = (e) => {
    const wasSingle = ivPointers.size === 1 && ivDragPointerId === e.pointerId;
    ivPointers.delete(e.pointerId);
    if (ivPointers.size < 2) {
      ivPinchStartDist = 0;
    }
    if (ivDragPointerId === e.pointerId) {
      ivDragPointerId = null;
      ivImg.classList.remove("is-dragging");
    }
    if (wasSingle && !ivMoved) {
      const now = performance.now();
      if (e.target === ivImg) {
        if (now - ivLastTapAt < 300) {
          ivLastTapAt = 0;
          ivSetZoom(ivZoom > 1.05 ? 1 : 2.4, true, e.clientX, e.clientY);
        } else {
          ivLastTapAt = now;
        }
      } else if (e.target === ivStage) {
        ivDialog.close();
      }
    }
  };
  ivStage.addEventListener("pointerup", endPointer);
  ivStage.addEventListener("pointercancel", endPointer);
}

boot();


// ------------------------------------------------------------------ 사용자 닉네임 (구글 ID 기본 + 설정에서 자유 변경)
let ownerDefaultName = "";
let ownerCustomNickname = "";

function formatOwnerCallName(name) {
  const n = String(name || "").trim();
  if (!n) return "대표님";
  return n.endsWith("님") ? n : `${n}님`;
}

function syncOwnerNicknameUI(data) {
  if (!data || typeof data !== "object") return;
  const defName = String(data.owner_default_name || "").trim();
  const customNick = String(data.owner_nickname || "").trim();
  const effName = String(data.owner_name || customNick || defName || "").trim();
  if (defName) ownerDefaultName = defName;
  ownerCustomNickname = customNick;
  if (effName && NAMES.web !== effName) {
    NAMES.web = effName;
    document.querySelectorAll(".msg.from-web .msg-author, .msg.from-web .sender-name").forEach((el) => {
      el.textContent = effName;
    });
  }
  const inp = $("#owner-nickname-input");
  if (inp) {
    inp.placeholder = defName ? `기본: ${defName}` : "기본: 구글 아이디";
    if (document.activeElement !== inp) {
      inp.value = customNick;
    }
  }
  const hint = $("#owner-nickname-hint");
  if (hint && effName) {
    const call = formatOwnerCallName(effName);
    hint.textContent = customNick
      ? `현재 호칭: ${call} (기본 구글 ID: ${defName || "-"}) — 닉네임을 바꾸면 다음 답변부터 즉시 적용돼요.`
      : `현재 기본 호칭: ${call} (구글 ID) — 원하는 닉네임을 입력해 언제든 바꿀 수 있어요.`;
  }
}

async function saveOwnerNickname(rawValue) {
  const nick = String(rawValue || "").trim().replace(/^@+/, "").slice(0, 24);
  const saveBtn = $("#owner-nickname-save-btn");
  const resetBtn = $("#owner-nickname-reset-btn");
  if (saveBtn) saveBtn.disabled = true;
  if (resetBtn) resetBtn.disabled = true;
  try {
    const res = await api("/api/chat/profile/nickname", {
      method: "POST",
      body: JSON.stringify({ nickname: nick }),
    });
    syncOwnerNicknameUI({
      owner_name: res.owner_name,
      owner_nickname: res.nickname || "",
      owner_default_name: res.default_name || ownerDefaultName,
    });
    lastFeedEtag = null;
    const call = formatOwnerCallName(res.owner_name);
    setStatus(nick ? `닉네임을 '${res.owner_name}'(호칭: ${call})으로 저장했어요.` : `구글 아이디 기본 호칭(${call})으로 초기화했어요.`);
    refreshFeed();
  } catch (e) {
    setStatus(`닉네임 저장 실패: ${e.message || e}`, true);
  } finally {
    if (saveBtn) saveBtn.disabled = false;
    if (resetBtn) resetBtn.disabled = false;
  }
}

$("#owner-nickname-save-btn")?.addEventListener("click", () => {
  saveOwnerNickname($("#owner-nickname-input")?.value || "");
});
$("#owner-nickname-reset-btn")?.addEventListener("click", () => {
  const inp = $("#owner-nickname-input");
  if (inp) inp.value = "";
  saveOwnerNickname("");
});
$("#owner-nickname-input")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.isComposing) {
    e.preventDefault();
    saveOwnerNickname($("#owner-nickname-input")?.value || "");
  }
});
