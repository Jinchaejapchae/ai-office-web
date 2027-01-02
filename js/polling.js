"use strict";

// 새 대화 받아 오기와 실시간 연결.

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
    approvals = data.approvals || [];

    syncCodingFromFeed(data);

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

    const sig = etag || JSON.stringify([renderData.items, approvals]);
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
