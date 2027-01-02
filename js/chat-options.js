"use strict";

// 설정창 열고 닫기, 참가 비서와 회의 방식.

// ------------------------------------------------------------------ 설정 메뉴 (체크리스트 다이얼로그)

const settingsDialog = $("#settings-dialog");

$("#settings-btn").addEventListener("click", () => {
  if (settingsDialog) settingsDialog.removeAttribute("data-drill");
  syncSettingsHeader();
  updateSettingsNavSummaries();
  settingsDialog.showModal();
  loadFamilyInviteSection();
  loadAppReleaseSection();
  loadRoomSkills();
});

// Fallback for browsers without <dialog closedby="any"> support (e.g. Safari)
if (!("closedBy" in HTMLDialogElement.prototype)) {
  const outside = (e, dialog) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  for (const dialog of [settingsDialog, $("#info-dialog")].filter(Boolean)) {
    let pressedOutside = false;
    dialog.addEventListener("pointerdown", (e) => {
      pressedOutside = outside(e, dialog);
    });
    dialog.addEventListener("pointerup", (e) => {
      if (pressedOutside && outside(e, dialog)) dialog.close();
    });
  }
}

function updateSettingsBadge() {
  const btn = $("#settings-btn");
  if (!btn) return;
  const modeText = mode === "one-on-one" && oneOnOneTarget
    ? `${NAMES[oneOnOneTarget] || oneOnOneTarget} 1:1`
    : `전체 회의 (${selectedParticipants().length}명 · ${discussionMode === "free" ? "자유 토론" : "순서제"} )`;
  btn.title = `회의 설정 — ${modeText}`;
  btn.setAttribute("aria-label", `회의 설정 (${modeText})`);
}

const PARTICIPANTS_STORAGE_KEY = "ai-office-participants-v1";
const ALL_AGENT_ORDER = ["muse", "gemini", "claude", "antigravity", "gpt", "pickle", "rok", "click", "butjjang", "bird"];
let lastStatusData = { agent_status: {}, items: [] };

function restoreSavedParticipants() {
  try {
    const raw = localStorage.getItem(PARTICIPANTS_STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!Array.isArray(saved) || !saved.length) return;
    const set = new Set(saved);
    $$(".participant-check").forEach((el) => { el.checked = set.has(el.value); });
  } catch {}
}

function saveParticipants() {
  try {
    localStorage.setItem(PARTICIPANTS_STORAGE_KEY, JSON.stringify(selectedParticipants()));
  } catch {}
}

function onParticipantsChanged() {
  saveParticipants();
  updateSettingsBadge();
  renderAgentStatus(lastStatusData);
  renderAgentConnectPanel();
}

restoreSavedParticipants();

$$(".participant-check").forEach((input) =>
  input.addEventListener("change", onParticipantsChanged));

$$('input[name="chat-mode"]').forEach((input) =>
  input.addEventListener("change", () => {
    if (!input.checked) return;
    const isMeeting = input.value === "meeting";
    mode = isMeeting ? "meeting" : "one-on-one";
    if (isMeeting) {
      oneOnOneTarget = null;
    } else {
      const picked = $('input[name="one-on-one-agent"]:checked');
      oneOnOneTarget = picked ? picked.value : "muse";
    }
    $("#one-on-one-row").hidden = isMeeting;
    $("#participant-row").hidden = !isMeeting;
    $("#turn-row").hidden = !activeMeetingId;
    $("#discussion-row").hidden = !isMeeting;
    updateSettingsBadge();
    renderAgentStatus(lastStatusData);
  }));

$$('input[name="one-on-one-agent"]').forEach((input) =>
  input.addEventListener("change", () => {
    if (!input.checked) return;
    oneOnOneTarget = input.value;
    updateSettingsBadge();
    renderAgentStatus(lastStatusData);
  }));

$$('input[name="meeting-turns"]').forEach((input) =>
  input.addEventListener("change", () => {
    if (!input.checked) return;
    meetingTurns = Number(input.value);
    sessionStorage.setItem("ai-office-turns", meetingTurns);
    updateSettingsBadge();
  }));

$$('input[name="discuss-mode"]').forEach((input) =>
  input.addEventListener("change", () => {
    if (!input.checked) return;
    discussionMode = input.value;
    sessionStorage.setItem("ai-office-discuss", discussionMode);
    updateSettingsBadge();
  }));

$("#end-btn").addEventListener("click", async () => {
  if (!activeMeetingId) return;
  settingsDialog.close();
  try {
    await api("/api/chat/end", {
      method: "POST",
      body: JSON.stringify({ meeting_id: activeMeetingId }),
    });
    refreshFeed();
  } catch (err) { setStatus(err.message); }
});

$("#extend-btn").addEventListener("click", async () => {
  if (!activeMeetingId) return;
  settingsDialog.close();
  try {
    await api("/api/chat/extend", {
      method: "POST",
      body: JSON.stringify({ meeting_id: activeMeetingId, add_turns: 4 }),
    });
    refreshFeed();
  } catch (err) { setStatus(err.message); }
});

for (const id of ["#save-btn", "#summarize-btn", "#clear-btn"]) {
  $(id)?.addEventListener("click", () => settingsDialog.close());
}

function selectedParticipants() {
  return $$(".participant-check:checked").map((el) => el.value);
}
