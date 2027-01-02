"use strict";

// 대화 목록 상태, 이전 대화 더 보기, 마지막 대화 저장.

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
  renderApprovalBar();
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
