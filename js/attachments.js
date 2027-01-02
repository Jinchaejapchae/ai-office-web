"use strict";

// 첨부 올리기와 보여 주기.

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
