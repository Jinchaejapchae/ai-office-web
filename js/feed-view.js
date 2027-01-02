"use strict";

// 말풍선을 바뀐 것만 새로 그리고 스크롤 맞추기.

function syncFeedNodes(feed, items) {
  approvalViews = computeApprovalViews();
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
      + (approvals && (item.approval || approvalViews.has(item.id))
        ? `|approval:${approvalViews.get(item.id)?.kind}:${approvalViews.get(item.id)?.label}` : "");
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
