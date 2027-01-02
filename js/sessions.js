"use strict";

// 세션 목록과 다른 기기에서 이어 보기.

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
