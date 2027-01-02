"use strict";

// 사진 크게 보기.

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
