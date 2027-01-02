"use strict";

// 휴대폰 화면 높이 맞추기, 코드 카드 복사.

// ------------------------------------------------------------------ 모바일 화면 자동 맞춤 (iPhone PWA · 카메라 복귀 · 키보드 하단 고정)
function isTextInputFocused() {
  const el = document.activeElement;
  if (!el) return false;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName === "INPUT") {
    const t = (el.type || "text").toLowerCase();
    return !["file", "checkbox", "radio", "button", "submit", "reset", "range", "color"].includes(t);
  }
  return Boolean(el.isContentEditable);
}

function syncMobileViewportHeight() {
  const rootStyle = document.documentElement.style;
  const vv = window.visualViewport;
  const keyboardOpen = isTextInputFocused();

  // 텍스트 입력 중이 아닐 때(예: 아이폰 카메라/사진첩 복귀 직후)는 iOS의 잔여 축소 높이를 무시하고 항상 전체 하단에 고정
  if (!keyboardOpen) {
    rootStyle.removeProperty("--app-vh");
    rootStyle.setProperty("--app-vtop", "0px");
    if (window.scrollY !== 0 || window.scrollX !== 0) {
      window.scrollTo(0, 0);
    }
    return;
  }

  const h = vv ? Math.round(vv.height) : window.innerHeight;
  const top = vv ? Math.max(0, Math.round(vv.offsetTop)) : 0;
  if (h > 200) {
    rootStyle.setProperty("--app-vh", `${h}px`);
  }
  rootStyle.setProperty("--app-vtop", `${top}px`);
}

let viewportResetTimers = [];
function scheduleViewportReset() {
  viewportResetTimers.forEach((t) => clearTimeout(t));
  viewportResetTimers = [0, 120, 350, 700].map((ms) => setTimeout(syncMobileViewportHeight, ms));
}

syncMobileViewportHeight();
window.addEventListener("resize", syncMobileViewportHeight, { passive: true });
window.addEventListener("orientationchange", scheduleViewportReset, { passive: true });
window.addEventListener("pageshow", scheduleViewportReset, { passive: true });
window.addEventListener("focus", scheduleViewportReset, { passive: true });
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") scheduleViewportReset();
});
document.addEventListener("focusin", () => setTimeout(syncMobileViewportHeight, 60));
document.addEventListener("focusout", scheduleViewportReset);
if (window.visualViewport) {
  window.visualViewport.addEventListener("resize", syncMobileViewportHeight, { passive: true });
  window.visualViewport.addEventListener("scroll", syncMobileViewportHeight, { passive: true });
}

// ------------------------------------------------------------------ 코드 카드 원클릭 복사
document.addEventListener("click", async (ev) => {
  const btn = ev.target && ev.target.closest ? ev.target.closest(".code-copy-btn") : null;
  if (!btn) return;
  const code = btn.getAttribute("data-copy-code") || "";
  if (!code) return;
  try {
    await navigator.clipboard.writeText(code);
    const lbl = btn.querySelector(".copy-lbl");
    btn.classList.add("is-copied");
    if (lbl) lbl.textContent = "복사됨";
    setTimeout(() => {
      btn.classList.remove("is-copied");
      if (lbl) lbl.textContent = "복사";
    }, 1500);
  } catch {
    setStatus("클립보드 복사에 실패했어요.", true);
  }
});
