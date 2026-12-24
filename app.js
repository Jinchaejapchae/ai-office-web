"use strict";

const CONFIG = window.AI_OFFICE_CONFIG;
const NAMES = { web: "대표님", muse: "뮤즈", pickle: "피클", rok: "록비서", click: "클릭", butjjang: "붓짱", bird: "버드", gemini: "Gemini", claude: "Claude", gpt: "챗지피티", antigravity: "Antigravity" };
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

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const API_TIMEOUT_MS = 30000;   // Render 무료 서버가 깨어나는 시간까지 고려

async function api(path, options = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), options.timeout || API_TIMEOUT_MS);
  let resp;
  try {
    resp = await fetch(CONFIG.RELAY_URL + path, {
      ...options,
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
        ...(options.headers || {}),
      },
    });
  } catch (err) {
    throw new Error(err.name === "AbortError" ? "서버 응답이 늦어요" : "네트워크 연결을 확인해 주세요");
  } finally {
    clearTimeout(timer);
  }
  if (resp.status === 401) { logout(); throw new Error("세션 만료"); }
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
  $("#who").textContent = email || sessionStorage.getItem("ai-office-email") || "";
  refreshFeed();
}

function logout() {
  sessionToken = "";
  sessionStorage.removeItem("ai-office-session");
  sessionStorage.removeItem("ai-office-email");
  clearTimeout(pollTimer);
  // 다음 로그인 전까지 이전 대화가 화면(DOM)에 남지 않게 비운다
  $("#feed").innerHTML = "";
  $("#feed").classList.remove("is-empty");
  $("#session-panel").close();
  feedNodes.clear();
  ackSent.clear();
  lastFeedSig = "";
  lastItems = [];
  pendingAttachments = [];
  renderAttachBar();
  clearReplyTarget();
  $("#room").hidden = true;
  $("#login-gate").hidden = false;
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
    showRoom(data.email);
  } catch (err) {
    $("#login-error").textContent = err.message;
  }
}

function boot() {
  $$('input[name="meeting-turns"]').forEach((el) => {
    el.checked = Number(el.value) === meetingTurns;
  });
  $$('input[name="discuss-mode"]').forEach((el) => {
    el.checked = el.value === discussionMode;
  });
  updateSettingsBadge();
  if (sessionToken) { showRoom(""); return; }
  const init = () => {
    if (!window.google?.accounts?.id) { setTimeout(init, 300); return; }
    google.accounts.id.initialize({
      client_id: CONFIG.GOOGLE_CLIENT_ID,
      callback: onGoogleCredential,
    });
    google.accounts.id.renderButton($("#google-btn"),
      { theme: "outline", size: "large", text: "signin_with" });
  };
  init();
}

$("#logout").addEventListener("click", logout);

// ------------------------------------------------------------------ 설정 메뉴 (체크리스트 다이얼로그)

const settingsDialog = $("#settings-dialog");

$("#settings-btn").addEventListener("click", () => {
  settingsDialog.showModal();
});

// Fallback for browsers without <dialog closedby="any"> support (e.g. Safari)
if (!("closedBy" in HTMLDialogElement.prototype)) {
  const outside = (e, dialog) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  for (const dialog of [settingsDialog, $("#session-panel")]) {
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

$$(".participant-check").forEach((input) =>
  input.addEventListener("change", updateSettingsBadge));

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
  }));

$$('input[name="one-on-one-agent"]').forEach((input) =>
  input.addEventListener("change", () => {
    if (!input.checked) return;
    oneOnOneTarget = input.value;
    updateSettingsBadge();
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
function syncFeedNodes(feed, items) {
  const wanted = [];
  const used = new Set();
  let lastDayKey = "";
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
      ? "|" + (original.message || original.reply || "") : "");
    let entry = feedNodes.get(key);
    if (!entry || entry.sig !== sig) {
      const node = feedItemNode(item);
      entry = node ? { sig, node } : null;
      if (entry) feedNodes.set(key, entry); else feedNodes.delete(key);
    }
    if (!entry) return;
    used.add(key);
    wanted.push(entry.node);
  });
  for (const key of [...feedNodes.keys()]) {
    if (!used.has(key)) feedNodes.delete(key);
  }
  let cur = feed.firstChild;
  for (const node of wanted) {
    if (node === cur) { cur = cur.nextSibling; continue; }
    feed.insertBefore(node, cur);
  }
  while (cur) { const next = cur.nextSibling; cur.remove(); cur = next; }
}

function feedNearBottom(feed = $("#feed")) {
  return feed.scrollHeight - feed.scrollTop - feed.clientHeight < 120;
}

function scrollFeedToBottomIfPinned() {
  if (!feedPinned) return;
  const feed = $("#feed");
  feed.scrollTop = feed.scrollHeight;
}

$("#feed").addEventListener("scroll", () => { feedPinned = feedNearBottom(); },
  { passive: true });

function renderFeed(data) {
  const items = data.items || [];
  lastItems = items;
  itemsById = new Map(items.map((i) => [i.id, i]));
  renderBriefing(data);
  renderConclusion(data);
  renderAgendas(data.agendas || []);
  const feed = $("#feed");
  syncFeedNodes(feed, items);
  // 대화가 하나도 없으면 빈 화면 가운데에 첫 질문을 띄운다
  feed.classList.toggle("is-empty", !feed.firstChild);

  const active = data.active_meetings || [];
  activeMeetingId = active.length ? active[active.length - 1].meeting_id : null;
  $("#turn-row").hidden = !activeMeetingId;
  $("#extend-btn").hidden = !activeMeetingId;
  $("#end-btn").hidden = !activeMeetingId;
  if (active.length) {
    const m = active[active.length - 1];
    const names = (m.participants || []).map((p) => NAMES[p] || p).join(" · ");
    if (m.mode === "free") {
      const queue = (m.claim_queue || []).map((p) => `✋ ${NAMES[p] || p}`).join(" → ");
      const mentioned = (m.mentioned || []).map((p) => `@${NAMES[p] || p}`).join(" ");
      let state = queue ? `발언 큐: ${queue}` :
        (mentioned ? `${mentioned} 지목 대기 중` : "손들기 대기 중");
      setStatus(`💬 자유 토론 (${names}, 발언 ${m.speech_count || 0}/${m.meeting_turns}) — ${state}`);
    } else {
      setStatus(`🤝 순서제 회의 (${names}, 최대 ${m.meeting_turns}턴) — 다음 답변을 기다려요`);
    }
  } else {
    setStatus("");
  }
  scrollFeedToBottomIfPinned();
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
  nameEl.textContent = `${AVATARS[source]} ${NAMES[source]}`;
  meta.appendChild(nameEl);
  const timeInfo = buildTimeLabel(source, item, pending);
  if (timeInfo.text) {
    const tEl = document.createElement("time");
    tEl.className = "msg-time";
    tEl.textContent = timeInfo.text;
    if (timeInfo.title) tEl.title = timeInfo.title;
    meta.appendChild(tEl);
  }
  if (item.turn_index && item.meeting_turns > 1) {
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = item.mode === "free"
      ? `발언 ${item.turn_index}/${item.meeting_turns}`
      : `회의 ${item.turn_index}/${item.meeting_turns}`;
    meta.appendChild(badge);
  }
  if (!pending) meta.appendChild(replyButton(item, NAMES[source], text));
  const body = document.createElement("div");
  body.className = "bubble" + (pending ? " pending" : "");
  const quote = quoteBlock(item);
  if (quote) body.appendChild(quote);
  const textEl = document.createElement("span");
  // 첨부만 보낸 메시지의 자리표시 문구는 숨긴다
  const showText = !(text === "(첨부 파일)" && (item.attachments || []).length);
  if (showText && text) {
    textEl.innerHTML = highlightMentions(text);
    body.appendChild(textEl);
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
const POLL_MAX_MS = 30000;

function schedulePoll() {
  clearTimeout(pollTimer);
  // 탭이 안 보이면 멈췄다가 다시 보일 때 바로 새로고침한다 (배터리·데이터·서버 부담 절약)
  if (!sessionToken || document.hidden) return;
  const delay = Math.min(POLL_MAX_MS, POLL_MS * 2 ** pollFailures);
  pollTimer = setTimeout(refreshFeed, delay);
}

async function loadFeed() {
  try {
    const data = await api("/api/chat/feed");
    if (!sessionToken) return;
    const wasFailing = pollFailures > 0;
    pollFailures = 0;
    const sig = JSON.stringify(data);
    if (sig !== lastFeedSig || wasFailing) {
      lastFeedSig = sig;
      renderFeed(data);
    }
    ackItems(data.items || []);
  } catch (err) {
    if (err.message === "세션 만료") return;
    pollFailures = Math.min(pollFailures + 1, 3);
    setStatus("연결 확인 중… " + err.message);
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
  if (document.hidden) clearTimeout(pollTimer);
  else refreshFeed();
});
window.addEventListener("online", () => { pollFailures = 0; refreshFeed(); });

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
      const link = document.createElement("a");
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener";
      const img = document.createElement("img");
      img.src = url;
      img.alt = meta.filename;
      img.loading = "lazy";
      img.decoding = "async";
      img.className = "attach-image";
      // 사진이 늦게 뜨며 높이가 늘어도 맨 아래를 보던 중이면 계속 맨 아래에 붙여 둔다
      img.addEventListener("load", scrollFeedToBottomIfPinned, { once: true });
      link.appendChild(img);
      wrap.appendChild(link);
    } else if (meta.kind === "video") {
      const video = document.createElement("video");
      video.src = url;
      video.controls = true;
      video.preload = "metadata";
      video.className = "attach-video";
      video.addEventListener("loadedmetadata", scrollFeedToBottomIfPinned, { once: true });
      wrap.appendChild(video);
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

function updateSendState() {
  const btn = $("#send-btn");
  btn.disabled = sending || uploadsInFlight > 0;
  btn.textContent = uploadsInFlight > 0 ? "업로드 중" : sending ? "보내는 중" : "보내기";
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
      const form = new FormData();
      form.append("file", file);
      const resp = await fetch(CONFIG.RELAY_URL + "/api/chat/upload", {
        method: "POST",
        headers: { Authorization: `Bearer ${sessionToken}` },
        body: form,
      });
      if (resp.status === 401) { logout(); return; }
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
  uploadFiles([...event.target.files]);
  event.target.value = "";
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
  const message = input.value.trim();
  if (!message && !pendingAttachments.length) return;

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
  if (replyTarget) payload.reply_to = replyTarget.id;
  if (pendingAttachments.length) {
    payload.attachments = pendingAttachments.map((m) => m.id);
  }

  input.value = "";
  sending = true;
  updateSendState();
  try {
    await api("/api/chat/send", { method: "POST", body: JSON.stringify(payload) });
    clearReplyTarget();
    pendingAttachments = [];
    renderAttachBar();
    if (payload.agenda_id) selectedAgendaId = null;
    feedPinned = true;  // 내가 보낸 말은 바로 보이게
    refreshFeed();
  } catch (err) {
    // 전송 중에 새로 입력한 글이 있으면 덮어쓰지 않는다
    if (!input.value) input.value = message;
    setStatus(err.message);
  } finally {
    sending = false;
    updateSendState();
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
  { id: "gpt", label: "챗지피티", sub: "추가", insert: "@챗지피티 ", kw: ["챗지피티", "gpt", "chatgpt"] },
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

function applyMentionItem(item) {
  const input = $("#input");
  if (!input || !mentionRange) return;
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
  if (!mentionMatches.length) { closeMentionMenu(); return; }
  mentionIdx = ((mentionIdx % mentionMatches.length) + mentionMatches.length) % mentionMatches.length;
  menu.innerHTML = "";
  mentionMatches.forEach((item, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mention-opt" + (idx === mentionIdx ? " active" : "");
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", String(idx === mentionIdx));
    btn.textContent = `@${item.label}`;
    btn.title = item.sub;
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
  mentionMatches = q
    ? MENTION_ITEMS.filter((it) => it.kw.some((k) => k.includes(q)))
    : MENTION_ITEMS.slice(0, 5);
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
    return `${modeLabel} (${names}) 발언 ${m.speech_count || 0}/${m.meeting_turns} — ${snippet(m.topic, 50)}`;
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
    const data = await api("/api/chat/clear", { method: "POST", body: "{}" });
    lastItems = [];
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
if (localStorage.getItem("ai-office-agenda-collapsed") === "0") {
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
  label.hidden = !selected;
  label.textContent = selected ? `선택한 안건: ${selected.title}` : "";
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

// ------------------------------------------------------------------ 세션 관리 (오른쪽 탭)
// 주제별로 지금 대화를 이 브라우저(localStorage)에 저장해 두고 다시 열어 본다.
// 저장하면 서버의 "화면 비우기"를 불러 대화창을 새로 시작한다(서버 원본은 그대로 보존).

const sessionPanel = $("#session-panel");
let openSessionId = null;

function sessionStoreKey() {
  const email = sessionStorage.getItem("ai-office-email") || "default";
  return `ai-office-sessions:${email}`;
}

function loadSessions() {
  // 이메일을 모르던 때(예전 로그인 유지) 저장한 목록은 이메일을 알게 되면 그 계정 목록으로 옮긴다
  const key = sessionStoreKey();
  if (key !== "ai-office-sessions:default") {
    const orphan = localStorage.getItem("ai-office-sessions:default");
    if (orphan) {
      try {
        const merged = [...JSON.parse(orphan), ...JSON.parse(localStorage.getItem(key) || "[]")];
        localStorage.setItem(key, JSON.stringify(merged));
        localStorage.removeItem("ai-office-sessions:default");
      } catch { /* 깨진 값은 그대로 둔다 */ }
    }
  }
  try {
    const list = JSON.parse(localStorage.getItem(sessionStoreKey()) || "[]");
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

function saveSessions(list) {
  localStorage.setItem(sessionStoreKey(), JSON.stringify(list));
}

function defaultSessionTitle(items) {
  const first = items.find((i) => i.source === "web" && i.message && i.message !== "(첨부 파일)");
  if (first) return snippet(first.message.replace(/@\S+\s*/g, ""), 30) || snippet(first.message, 30);
  return `${fmtTime(new Date().toISOString())} 대화`;
}

function renderSessionList() {
  const list = $("#session-list");
  list.innerHTML = "";
  const sessions = loadSessions();
  if (!sessions.length) {
    const li = document.createElement("li");
    li.className = "agenda-empty";
    li.textContent = "저장한 세션이 없어요. 위에서 현재 대화를 추가해 보세요.";
    list.appendChild(li);
    return;
  }
  for (const sess of sessions) {
    const li = document.createElement("li");
    li.className = "session-item";
    const open = document.createElement("button");
    open.type = "button";
    open.className = "session-open";
    const title = document.createElement("strong");
    title.textContent = sess.title;
    const meta = document.createElement("span");
    meta.className = "session-meta";
    meta.textContent = `${fmtTime(sess.created_at)} · 메시지 ${sess.count}개`;
    open.append(title, meta);
    open.addEventListener("click", () => showSessionDetail(sess.id));
    const del = document.createElement("button");
    del.type = "button";
    del.className = "tool danger session-delete";
    del.textContent = "삭제";
    del.setAttribute("aria-label", `${sess.title} 세션 삭제`);
    del.addEventListener("click", () => {
      if (!confirm(`'${sess.title}' 세션을 이 목록에서 지울까요?\n서버에 있는 원본 대화는 그대로예요.`)) return;
      saveSessions(loadSessions().filter((x) => x.id !== sess.id));
      renderSessionList();
    });
    li.append(open, del);
    list.appendChild(li);
  }
}

function showSessionList() {
  openSessionId = null;
  $("#session-detail-view").hidden = true;
  $("#session-list-view").hidden = false;
  $("#session-feed").innerHTML = "";
  renderSessionList();
}

function showSessionDetail(id) {
  const sess = loadSessions().find((x) => x.id === id);
  if (!sess) { showSessionList(); return; }
  openSessionId = id;
  $("#session-list-view").hidden = true;
  $("#session-detail-view").hidden = false;
  $("#session-detail-title").textContent = sess.title;
  $("#session-detail-meta").textContent = `${fmtTime(sess.created_at)} 저장 · 메시지 ${sess.count}개`;
  const box = $("#session-feed");
  box.innerHTML = "";
  let lastDayKey = "";
  for (const item of sess.items) {
    const refIso = item.replied_at || item.created_at;
    const dayKey = fmtDayKey(refIso);
    if (dayKey && dayKey !== lastDayKey) { lastDayKey = dayKey; box.appendChild(dateDivider(refIso)); }
    const node = feedItemNode(item);
    if (node) box.appendChild(node);
  }
  $("#session-detail-view").scrollTop = 0;
}

$("#sessions-btn").addEventListener("click", () => {
  showSessionList();
  sessionPanel.showModal();
});
$("#session-back").addEventListener("click", showSessionList);
$("#session-download").addEventListener("click", () => {
  const sess = loadSessions().find((x) => x.id === openSessionId);
  if (!sess) return;
  const safe = sess.title.replace(/[\\/:*?"<>|\s]+/g, "-").slice(0, 40);
  downloadMarkdown(`ai-office-${safe || "session"}.md`, conversationMarkdown(sess.items));
});

let addingSession = false;
$("#session-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (addingSession) return;
  // 답변 대기 중인 자리표시는 저장하지 않는다
  const items = lastItems.filter((i) => !(i.status === "pending" && !i.reply && i.source !== "web"));
  if (!items.length) { setStatus("저장할 대화가 없어요."); return; }
  const titleInput = $("#session-title");
  const title = titleInput.value.trim() || defaultSessionTitle(items);
  if (activeMeetingId &&
      !confirm("회의가 아직 진행 중이에요. 그래도 지금까지의 대화를 저장하고 대화창을 새로 시작할까요?")) return;
  const sess = {
    id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    title,
    created_at: new Date().toISOString(),
    count: items.filter((i) => i.source === "web" || i.reply).length,
    items: JSON.parse(JSON.stringify(items)),
  };
  addingSession = true;
  $("#session-add").disabled = true;
  try {
    try {
      saveSessions([sess, ...loadSessions()]);
    } catch {
      setStatus("브라우저 저장 공간이 부족해 세션을 저장하지 못했어요. 오래된 세션을 지워 주세요.");
      return;
    }
    titleInput.value = "";
    renderSessionList();
    try {
      await api("/api/chat/clear", { method: "POST", body: "{}" });
    } catch (err) {
      setStatus(`세션은 저장했지만 대화창을 비우지 못했어요: ${err.message}`);
      return;
    }
    lastItems = [];
    clearReplyTarget();
    pendingAttachments = [];
    renderAttachBar();
    sessionPanel.close();
    feedPinned = true;
    await refreshFeed();
    setStatus(`'${title}' 세션으로 저장하고 새 대화를 시작했어요.`);
  } finally {
    addingSession = false;
    $("#session-add").disabled = false;
  }
});

// ------------------------------------------------------------------ 새 버전 알림
// GitHub Pages는 index.html을 브라우저에 최대 10분 캐시한다. 그래서 배포 직후 새로고침해도
// 옛 화면이 뜰 수 있다. 가끔 캐시를 건너뛴 index.html을 받아 app.js 버전이 바뀌었으면 알려 준다.

const APP_VERSION = (document.currentScript?.src.match(/[?&]v=([^&#]+)/) || [])[1] || "";
const UPDATE_CHECK_MS = 5 * 60 * 1000;
let lastUpdateCheck = 0;

async function checkForUpdate() {
  if (!APP_VERSION || !$("#update-bar").hidden) return;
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

$("#update-reload").addEventListener("click", () => location.reload());
setInterval(() => { if (!document.hidden) checkForUpdate(); }, UPDATE_CHECK_MS);
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkForUpdate(); });
checkForUpdate();

boot();
