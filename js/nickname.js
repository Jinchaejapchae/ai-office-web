"use strict";

// 구글 이름 대신 쓸 호칭.

// ------------------------------------------------------------------ 사용자 닉네임 (구글 ID 기본 + 설정에서 자유 변경)
let ownerDefaultName = "";
let ownerCustomNickname = "";

function formatOwnerCallName(name) {
  const n = String(name || "").trim();
  if (!n) return "대표님";
  return n.endsWith("님") ? n : `${n}님`;
}

function syncOwnerNicknameUI(data) {
  if (!data || typeof data !== "object") return;
  const defName = String(data.owner_default_name || "").trim();
  const customNick = String(data.owner_nickname || "").trim();
  const effName = String(data.owner_name || customNick || defName || "").trim();
  if (defName) ownerDefaultName = defName;
  ownerCustomNickname = customNick;
  if (effName && NAMES.web !== effName) {
    NAMES.web = effName;
    document.querySelectorAll(".msg.from-web .msg-author, .msg.from-web .sender-name").forEach((el) => {
      el.textContent = effName;
    });
  }
  const inp = $("#owner-nickname-input");
  if (inp) {
    inp.placeholder = defName ? `기본: ${defName}` : "기본: 구글 아이디";
    if (document.activeElement !== inp) {
      inp.value = customNick;
    }
  }
  const hint = $("#owner-nickname-hint");
  if (hint && effName) {
    const call = formatOwnerCallName(effName);
    hint.textContent = customNick
      ? `현재 호칭: ${call} (기본 구글 ID: ${defName || "-"}) — 닉네임을 바꾸면 다음 답변부터 즉시 적용돼요.`
      : `현재 기본 호칭: ${call} (구글 ID) — 원하는 닉네임을 입력해 언제든 바꿀 수 있어요.`;
  }
}

async function saveOwnerNickname(rawValue) {
  const nick = String(rawValue || "").trim().replace(/^@+/, "").slice(0, 24);
  const saveBtn = $("#owner-nickname-save-btn");
  const resetBtn = $("#owner-nickname-reset-btn");
  if (saveBtn) saveBtn.disabled = true;
  if (resetBtn) resetBtn.disabled = true;
  try {
    const res = await api("/api/chat/profile/nickname", {
      method: "POST",
      body: JSON.stringify({ nickname: nick }),
    });
    syncOwnerNicknameUI({
      owner_name: res.owner_name,
      owner_nickname: res.nickname || "",
      owner_default_name: res.default_name || ownerDefaultName,
    });
    lastFeedEtag = null;
    const call = formatOwnerCallName(res.owner_name);
    setStatus(nick ? `닉네임을 '${res.owner_name}'(호칭: ${call})으로 저장했어요.` : `구글 아이디 기본 호칭(${call})으로 초기화했어요.`);
    refreshFeed();
  } catch (e) {
    setStatus(`닉네임 저장 실패: ${e.message || e}`, true);
  } finally {
    if (saveBtn) saveBtn.disabled = false;
    if (resetBtn) resetBtn.disabled = false;
  }
}

$("#owner-nickname-save-btn")?.addEventListener("click", () => {
  saveOwnerNickname($("#owner-nickname-input")?.value || "");
});
$("#owner-nickname-reset-btn")?.addEventListener("click", () => {
  const inp = $("#owner-nickname-input");
  if (inp) inp.value = "";
  saveOwnerNickname("");
});
$("#owner-nickname-input")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.isComposing) {
    e.preventDefault();
    saveOwnerNickname($("#owner-nickname-input")?.value || "");
  }
});
