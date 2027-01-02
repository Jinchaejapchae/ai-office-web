"use strict";

// 오른쪽 패널의 파일 목록.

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
