"use strict";

// 설정창 메뉴.

// ------------------------------------------------------------------ 설정창 데스크톱 호버·클릭 + 아이폰 자동 드릴다운
const SETTINGS_TITLES = {
  chat: "대화 · 참가 비서",
  skills: "스킬 · MCP",
  exec: "실행 권한 · 코드 연동",
  notify: "답변 알림",
  theme: "화면 테마",
  invite: "가족 초대 · 앱 받기",
  connect: "비서 연결 · 방 키",
  record: "대화 기록",
};
let activeSettingsPane = "chat";
let settingsHoverTimer = null;

function isMobileSettingsWidth() {
  return window.matchMedia("(max-width: 599px)").matches;
}

function syncSettingsHeader() {
  const backBtn = $("#settings-back-btn");
  const titleEl = $("#settings-title");
  const drilled = settingsDialog && settingsDialog.getAttribute("data-drill") === "1" && isMobileSettingsWidth();
  if (backBtn) backBtn.hidden = !drilled;
  if (titleEl) titleEl.textContent = drilled ? (SETTINGS_TITLES[activeSettingsPane] || "설정") : "설정";
}

function selectSettingsPane(id, opts = {}) {
  if (!id) return;
  activeSettingsPane = id;
  $$(".snav-item").forEach((b) => b.classList.toggle("is-active", b.dataset.snav === id));
  $$(".settings-pane").forEach((pane) => pane.classList.toggle("is-active", pane.dataset.settingsPane === id));
  if (opts.drill && isMobileSettingsWidth() && settingsDialog) {
    settingsDialog.setAttribute("data-drill", "1");
  }
  syncSettingsHeader();
}

function syncInviteNavVisibility() {
  const navBtn = document.querySelector('.snav-item[data-snav="invite"]');
  if (!navBtn) return;
  const invSec = $("#family-invite-section");
  const appSec = $("#app-release-section");
  const visible = Boolean((invSec && !invSec.hidden) || (appSec && !appSec.hidden));
  navBtn.hidden = !visible;
  if (!visible && activeSettingsPane === "invite") {
    selectSettingsPane("chat");
  }
  const sub = document.querySelector('[data-snav-sub="invite"]');
  if (sub) {
    const hasInv = invSec && !invSec.hidden;
    const hasApp = appSec && !appSec.hidden;
    sub.textContent = hasInv && hasApp ? "초대 · 앱 받기" : (hasInv ? "원클릭 초대" : "맥 · 윈도우 · 안드로이드");
  }
}

function updateSettingsNavSummaries() {
  const setSub = (k, txt) => {
    const el = document.querySelector(`[data-snav-sub="${k}"]`);
    if (el) el.textContent = txt;
  };
  const modeVal = document.querySelector('input[name="chat-mode"]:checked')?.value || "meeting";
  const checkedAgents = $$(".participant-check:checked").length;
  const discussVal = document.querySelector('input[name="discuss-mode"]:checked')?.value || "free";
  setSub("chat", modeVal === "one-on-one" ? "1:1 대화" : `회의 · ${checkedAgents}명 · ${discussVal === "round" ? "순서" : "자유"}`);

  const execVal = document.querySelector('input[name="local-exec-mode"]:checked')?.value || "approve";
  const execLbl = execVal === "allow" ? "바로 허용" : (execVal === "off" ? "대화 전용" : "승인 후");
  const bridgeLbl = bridgeWorkMode ? "즉시" : "승인";
  setSub("exec", `${execLbl} · 코드 ${bridgeLbl}`);

  const notVal = document.querySelector('input[name="notify-mode"]:checked')?.value || "all";
  setSub("notify", notVal === "muse" ? "뮤즈만" : (notVal === "off" ? "끄기" : "개별 알림"));

  const thVal = document.querySelector('input[name="style-preset"]:checked')?.value || "apple";
  setSub("theme", thVal === "warm" ? "Claude 웜" : (thVal === "linear" ? "Linear 정밀" : "Apple 기본"));
}

$$(".snav-item").forEach((btn) => {
  const id = btn.dataset.snav;
  btn.addEventListener("pointerenter", (ev) => {
    if (ev.pointerType && ev.pointerType !== "mouse") return;
    if (isMobileSettingsWidth()) return;
    clearTimeout(settingsHoverTimer);
    settingsHoverTimer = setTimeout(() => selectSettingsPane(id), 80);
  });
  btn.addEventListener("click", () => {
    clearTimeout(settingsHoverTimer);
    selectSettingsPane(id, { drill: isMobileSettingsWidth() });
  });
});

$("#settings-back-btn")?.addEventListener("click", () => {
  if (settingsDialog) settingsDialog.removeAttribute("data-drill");
  syncSettingsHeader();
});

settingsDialog?.addEventListener("change", () => {
  updateSettingsNavSummaries();
});

window.addEventListener("resize", syncSettingsHeader, { passive: true });
