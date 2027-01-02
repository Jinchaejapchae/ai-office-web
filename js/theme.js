"use strict";

// 정보 창, 테마, 알림 말(토스트).

const infoDialog = $("#info-dialog");
$("#info-btn")?.addEventListener("click", () => {
  if (!infoDialog) return;
  if (infoDialog.open) infoDialog.close();
  else infoDialog.showModal();
});
$("#agenda-selected-clear")?.addEventListener("click", () => {
  selectedAgendaId = null;
  renderAgendas(lastAgendas);
});

function updateInfoBadge() {
  const badge = $("#info-badge");
  if (!badge) return;
  const needApproval = !!(lastConclusion && (
    lastConclusion.approval_needed === true ||
    (typeof lastConclusion.approval_needed === "string" && lastConclusion.approval_needed.trim() !== "")
  ));
  const openAgendas = (lastAgendas || []).filter((a) => a.status !== "done").length;
  if (needApproval) {
    badge.textContent = "!";
    badge.classList.add("alert");
    badge.hidden = false;
  } else if (openAgendas > 0) {
    badge.textContent = String(openAgendas);
    badge.classList.remove("alert");
    badge.hidden = false;
  } else {
    badge.hidden = true;
    badge.classList.remove("alert");
  }
}

const THEME_ICONS = {
  auto: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M12 4v16a8 8 0 0 0 0-16z" fill="currentColor" stroke="none"/></svg>',
  dark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
  light: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="4.22" y1="4.22" x2="6.34" y2="6.34"/><line x1="17.66" y1="17.66" x2="19.78" y2="19.78"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/><line x1="4.22" y1="19.78" x2="6.34" y2="17.66"/><line x1="17.66" y1="6.34" x2="19.78" y2="4.22"/></svg>',
};
const THEME_LABELS = { auto: "테마: 시스템 자동 (클릭하여 다크로 전환)", dark: "테마: 다크 모드 (클릭하여 라이트로 전환)", light: "테마: 라이트 모드 (클릭하여 자동으로 전환)" };

function applyTheme(mode) {
  const next = mode === "dark" || mode === "light" ? mode : "auto";
  localStorage.setItem("ai-office-theme", next);
  if (next === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = next;
  const btn = $("#theme-btn");
  if (btn) {
    btn.innerHTML = THEME_ICONS[next];
    btn.title = THEME_LABELS[next];
  }
}
function applyStylePreset(preset) {
  const clean = (preset === "warm" || preset === "linear") ? preset : "apple";
  if (clean === "apple") delete document.documentElement.dataset.style;
  else document.documentElement.dataset.style = clean;
  localStorage.setItem("ai-office-style-preset", clean);
  document.querySelectorAll('input[name="style-preset"]').forEach((el) => {
    el.checked = el.value === clean;
  });
}
document.querySelectorAll('input[name="style-preset"]').forEach((el) => {
  el.addEventListener("change", () => {
    if (el.checked) applyStylePreset(el.value);
  });
});
applyStylePreset(localStorage.getItem("ai-office-style-preset") || "apple");

applyTheme(localStorage.getItem("ai-office-theme") || "auto");
$("#theme-btn")?.addEventListener("click", () => {
  const cur = localStorage.getItem("ai-office-theme") || "auto";
  const order = ["auto", "dark", "light"];
  applyTheme(order[(order.indexOf(cur) + 1) % order.length]);
});

const inputEl = $("#input");
inputEl?.addEventListener("input", () => {
  inputEl.style.height = "auto";
  inputEl.style.height = Math.min(inputEl.scrollHeight, 160) + "px";
});

let toastTimer = null;
function showToast(message) {
  const box = $("#toast-banner");
  const txt = $("#toast-text");
  if (!box || !txt) return;
  txt.textContent = message;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    box.hidden = true;
  }, 3500);
}
