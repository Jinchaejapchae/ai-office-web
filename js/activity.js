"use strict";

// 진행 중인 작업 한 줄 상태와 멈추기.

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
