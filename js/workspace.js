"use strict";

// 오른쪽 패널의 미리보기와 협업 보드.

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
