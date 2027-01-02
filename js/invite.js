"use strict";

// 가족 초대와 앱 받기.

// ------------------------------------------------------------------ 가족 · 지인 원클릭 초대 (관리자 전용)
let lastInviteText = "";

function buildInviteGuideText(email) {
  const webUrl = `${location.origin}${location.pathname}`;
  return [
    `[AI 비서실 초대] ${email} 전용 방이 준비됐어요!`,
    `1. 아래 링크를 Safari/Chrome에서 열기: ${webUrl}`,
    `2. '${email}' 구글 계정으로 로그인 1번만 누르면 끝! (앱 설치·비밀번호 입력 없음)`,
    "3. 아이폰은 공유 → '홈 화면에 추가', 맥 Safari는 파일 → 'Dock에 추가'하면 앱처럼 바로 열립니다.",
  ].join("\n");
}

function renderInvitedRooms(rooms) {
  const box = $("#invite-rooms-list");
  if (!box) return;
  box.textContent = "";
  const dynamic = (rooms || []).filter((r) => r && r.kind === "dynamic");
  if (!dynamic.length) return;
  for (const r of dynamic) {
    const row = document.createElement("div");
    row.className = "invite-item";
    const main = document.createElement("span");
    main.className = "invite-item-main";
    main.textContent = r.owner_email ? `${r.owner_email} (${r.room})` : r.room;
    const badge = document.createElement("span");
    const museReady = Array.isArray(r.agent_sources) && r.agent_sources.includes("muse");
    badge.className = `agent-status-chip ${museReady ? "is-on" : "is-off"}`;
    badge.textContent = museReady ? "뮤즈 연결됨" : "1분 내 연결";
    row.append(main, badge);
    box.appendChild(row);
  }
}

async function loadFamilyInviteSection() {
  const sec = $("#family-invite-section");
  if (!sec || !sessionToken) {
    if (sec) sec.hidden = true;
    return;
  }
  try {
    const resp = await fetch(CONFIG.RELAY_URL + "/api/admin/rooms", {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    if (!resp.ok) {
      sec.hidden = true;
      syncInviteNavVisibility();
      return;
    }
    const data = await resp.json();
    sec.hidden = false;
    renderInvitedRooms(data.rooms);
    syncInviteNavVisibility();
  } catch {
    sec.hidden = true;
  }
}

async function createFamilyInvite() {
  const input = $("#invite-email-input");
  const hint = $("#invite-hint");
  const copyBox = $("#invite-copy-box");
  const copyMsg = $("#invite-copy-msg");
  if (!input || !sessionToken) return;
  const email = input.value.trim().toLowerCase();
  if (!email || !email.includes("@") || !email.split("@")[1].includes(".")) {
    if (hint) hint.textContent = "올바른 Gmail 주소를 입력해 주세요 (예: user@gmail.com).";
    return;
  }
  const btn = $("#invite-create-btn");
  if (btn) btn.disabled = true;
  if (hint) hint.textContent = "전용 방을 만드는 중...";
  try {
    const resp = await fetch(CONFIG.RELAY_URL + "/api/admin/rooms", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({ owner_email: email }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.detail || `HTTP ${resp.status}`);
    }
    input.value = "";
    lastInviteText = buildInviteGuideText(email);
    if (hint) hint.textContent = `✓ '${data.room}' 전용 방 생성 완료! 1분 안에 Oracle이 뮤즈·비서를 자동 연결합니다.`;
    if (copyMsg) copyMsg.textContent = `${email}님께 아래 안내를 보내고 구글 로그인만 하시면 됩니다.`;
    if (copyBox) copyBox.hidden = false;
    loadFamilyInviteSection();
  } catch (e) {
    if (hint) hint.textContent = `초대 실패: ${e.message || e}`;
  } finally {
    if (btn) btn.disabled = false;
  }
}

$("#invite-create-btn")?.addEventListener("click", createFamilyInvite);
$("#invite-email-input")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); createFamilyInvite(); }
});
$("#invite-copy-btn")?.addEventListener("click", async () => {
  if (!lastInviteText) return;
  try {
    await navigator.clipboard.writeText(lastInviteText);
    setStatus("초대 안내와 링크를 복사했어요! 카톡/문자로 바로 보내세요.");
  } catch {
    setStatus("복사에 실패했어요. 링크: " + location.origin + location.pathname, true);
  }
});

// ------------------------------------------------------------------ 앱 받기 (맥 · 윈도우 · 안드로이드, Oracle 호스팅)
const APP_RELEASES = {
  mac: { label: "맥", hint: "압축을 풀고 응용 프로그램 폴더에 넣어 주세요. 다음부터는 앱 안에서 업데이트됩니다." },
  windows: { label: "윈도우", hint: "받은 파일을 실행해 주세요. '추가 정보'가 보이면 누른 뒤 '실행'을 누르면 됩니다." },
  android: { label: "안드로이드", hint: "받은 파일을 열어 설치해 주세요. 처음 한 번 '이 출처 허용'을 물어봅니다." },
};

async function loadAppReleaseSection() {
  const sec = $("#app-release-section");
  if (!sec) return;
  const token = sessionToken;
  const found = token ? await Promise.all(Object.keys(APP_RELEASES).map(async (platform) => {
    try {
      const resp = await fetch(`${CONFIG.RELAY_URL}/api/app/${platform}/latest`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = resp.ok ? await resp.json() : null;
      return data?.available && data.version ? { platform, ...data } : null;
    } catch {
      return null;
    }
  })) : [];
  if (token !== sessionToken) return; // 기다리는 사이 로그아웃했거나 계정이 바뀜
  const releases = found.filter(Boolean);
  $("#app-release-list").replaceChildren(...releases.map(appReleaseRow));
  sec.hidden = !releases.length;
  syncInviteNavVisibility();
}

function appReleaseRow(rel) {
  const { label, hint } = APP_RELEASES[rel.platform];
  const row = document.createElement("div");
  row.className = "app-release-row";
  const info = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = `${label} 앱`;
  const ver = document.createElement("span");
  ver.className = "app-release-ver";
  ver.textContent = `v${rel.version}`;
  const help = document.createElement("p");
  help.className = "cb-settings-hint";
  help.textContent = hint;
  info.append(name, ver, help);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "cb-insert-btn";
  btn.textContent = "받기";
  btn.setAttribute("aria-label", `${label} 앱 받기`);
  btn.addEventListener("click", () => downloadAppRelease(rel, btn));
  row.append(info, btn);
  return row;
}

async function downloadAppRelease(rel, btn) {
  if (!sessionToken) return;
  const { label } = APP_RELEASES[rel.platform];
  btn.disabled = true;
  btn.textContent = "받는 중…";
  try {
    const resp = await fetch(CONFIG.RELAY_URL + rel.download_path, {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const url = URL.createObjectURL(await resp.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = rel.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    setStatus(`${label} 앱을 받았어요.`);
  } catch (e) {
    setStatus(`${label} 앱을 받지 못했어요: ${e.message || e}`, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "받기";
  }
}
