"use strict";

// 새 버전이 나왔는지 확인.

// ------------------------------------------------------------------ 새 버전 알림
const APP_VERSION = (document.currentScript?.src.match(/[?&]v=([^&#]+)/) || [])[1] || "";
const UPDATE_CHECK_MS = 5 * 60 * 1000;
let lastUpdateCheck = 0;

async function checkForUpdate() {
  if (!APP_VERSION || !$("#update-bar") || !$("#update-bar").hidden) return;
  if (Date.now() - lastUpdateCheck < 60 * 1000) return;
  lastUpdateCheck = Date.now();
  try {
    const url = new URL("index.html", location.href);
    url.searchParams.set("check", String(Date.now()));
    const resp = await fetch(url, { cache: "no-store" });
    if (!resp.ok) return;
    const live = ((await resp.text()).match(/app\.js\?v=([^"'&#\s]+)/) || [])[1];
    if (live && live !== APP_VERSION) $("#update-bar").hidden = false;
  } catch { /* 오프라인이면 다음에 다시 */ }
}

$("#update-reload")?.addEventListener("click", () => location.reload());
setInterval(() => { if (!document.hidden) checkForUpdate(); }, UPDATE_CHECK_MS);
document.addEventListener("visibilitychange", () => { if (!document.hidden) checkForUpdate(); });
checkForUpdate();
