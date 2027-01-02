"use strict";

// 코드 연동과 기기 사이 Coding ON/OFF 맞추기.

// ------------------------------------------------------------------ 코드 연동 퀵바 (Claude Code · Antigravity CLI)

const DEFAULT_BRIDGE_REPOS = [
  "EarthCity", "Aether", "Claude-config", "WatchList",
  "mallang-blocks", "shift-calendar", "Ppoyo",
  "ArchiveTools", "AtmoTable", "Instron", "OCS_Alarm",
  "docutrans", "shaheen-pe-pfd", "shiftAlarm",
];
// 첫 피드를 받기 전에는 꺼진 것으로 본다. 그 뒤에는 서버에 적힌 이 방의 상태를 따른다.
let bridgeWorkMode = false;
// 탭마다 다른 방에 로그인할 수 있으므로 쓰는 값은 메모리에 둔다. localStorage는 처음 값과 예전 릴레이용이다.
let codingTarget = localStorage.getItem("ai-office-cb-target") || "muse_team";
let codingRepo = localStorage.getItem("ai-office-cb-repo") || "EarthCity";

// 다른 기기에서 고른 저장소가 이 기기 목록에 없어도 보이고 그대로 쓰이게 한다
function withSelectedRepo(repos) {
  return [...new Set(codingRepo.startsWith(NEW_PROJECT_PREFIX) ? repos : [...repos, codingRepo])];
}

function loadBridgeRepos() {
  try {
    const saved = JSON.parse(localStorage.getItem("ai-office-cb-repos") || "[]");
    if (Array.isArray(saved) && saved.length) {
      return withSelectedRepo([...DEFAULT_BRIDGE_REPOS, ...saved.map(String).filter(Boolean)]);
    }
  } catch {}
  return withSelectedRepo(DEFAULT_BRIDGE_REPOS);
}

function saveCustomBridgeRepo(name) {
  const clean = String(name || "").trim().replace(/\s+/g, "");
  if (!clean) return;
  const list = loadBridgeRepos();
  if (!list.includes(clean)) {
    list.push(clean);
    localStorage.setItem("ai-office-cb-repos", JSON.stringify(list));
  }
}

function renderCodeBridgeSettings() {
  const repoSel = $("#cb-repo-select");
  document.querySelectorAll('input[name="cb-mode"]').forEach((el) => {
    el.checked = el.value === (bridgeWorkMode ? "work" : "read");
  });
  if (!repoSel) return;

  const repos = loadBridgeRepos();
  repoSel.innerHTML = "";
  for (const r of repos) {
    const opt = document.createElement("option");
    opt.value = r;
    opt.textContent = r;
    repoSel.appendChild(opt);
  }
  const addOpt = document.createElement("option");
  addOpt.value = "__add__";
  addOpt.textContent = "+ 저장소 직접 추가…";
  repoSel.appendChild(addOpt);
  repoSel.value = repos.includes(codingRepo) ? codingRepo : repos[0];
}

function applyCodeBridgePrefix() {
  const input = $("#input");
  const repoSel = $("#cb-repo-select");
  if (!input || !repoSel) return;
  const repo = repoSel.value && repoSel.value !== "__add__" ? repoSel.value : "";
  const parts = [];
  if (bridgeWorkMode) parts.push("[작업]");
  if (repo) parts.push(repo);
  const tag = parts.length ? parts.join(" ") + " " : "";

  let rest = (input.value || "").trimStart();
  let existingMention = "";
  const mentionMatch = rest.match(/^(@\S+)\s*/);
  if (mentionMatch) {
    existingMention = mentionMatch[1] + " ";
    rest = rest.slice(mentionMatch[0].length);
  }
  const knownRepos = loadBridgeRepos().map((r) => r.toLowerCase());
  const headMatch = rest.match(/^(?:\[작업\]\s+)?(?:([A-Za-z0-9_.-]+)\s+)?/i);
  if (headMatch && headMatch[0]) {
    const maybeRepo = (headMatch[1] || "").toLowerCase();
    if (headMatch[0].includes("[작업]") || (maybeRepo && knownRepos.includes(maybeRepo))) {
      rest = rest.slice(headMatch[0].length);
    }
  }
  input.value = existingMention + tag + rest.trimStart();
  input.dispatchEvent(new Event("input"));
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

async function sendQuickBridgeAction(agentSource, command, toastText) {
  if (sending) return false;
  const mention = agentSource === "antigravity" ? "@Antigravity" : "@Claude";
  const payload = {
    message: `${mention} ${command}`,
    participants: [agentSource],
    meeting_turns: 1,
    target: agentSource,
    mention_only: true,
    session_id: currentSessionId,
  };
  if (activeMeetingId) payload.meeting_id = activeMeetingId;
  sending = true;
  updateSendState();
  try {
    await api("/api/chat/send", { method: "POST", body: JSON.stringify(payload) });
    showToast(toastText);
    feedPinned = true;
    refreshFeed();
    return true;
  } catch (err) {
    setStatus(err.message);
    return false;
  } finally {
    sending = false;
    updateSendState();
  }
}

// "승인 #k7q2m" → "승인". worker/approval_ids.py의 split_id와 같아야 한다.
function withoutTaskId(text) {
  const body = String(text || "").trim();
  const m = body.length <= 120 && body.replace(/[\s)\]`*!.~?]+$/, "").match(/^([\s\S]*)#[2-9a-hjkmnp-z]{5}$/i);
  if (!m) return body;
  return m[1].replace(/[\s(\[`*]+$/, "").replace(/(?:작업 ?)?번호$/, "").replace(/[\s(\[`*]+$/, "") || body;
}
// 승인·취소·PR·머지 같은 짧은 답은 [작업]을 붙이지 않는다. worker/claude_bridge.py와 local_task_runner.py의 답 목록과 같아야 한다.
const CODING_SHORT_CONTROL_RE = /^(?:(?:@\S+\s+)*(?:승인(?:해|해줘|합니다|할게)?|진행(?:해|해줘|하세요|하자)?|실행(?:해|해줘)?|허용(?:해|해줘|할게)?|바로\s*(?:실행|진행|해줘|고쳐줘)|해줘|고쳐줘|수정해줘|그렇게\s*해|올려(?:줘|주세요)?|푸시(?:해|해줘)?|pr\s*(?:올려|올려줘|올리기|생성|만들어|만들어줘)|올리고\s*머지(?:해|해줘)?|푸시하고\s*머지(?:해|해줘)?|pr\s*올리고\s*머지(?:해|해줘)?|push\s*(?:and|&)\s*merge|머지(?:해|해줘|합니다)?|pr\s*머지(?:해|해줘)?|병합(?:해|해줘)?|취소(?:해|해줘|합니다)?|중단(?:해)?|중지|그만|아니(?:요)?|안\s*(?:할게|해)|하지\s*마|유지(?:해|해줘)?|로컬\s*유지|나중에|닫기|그냥\s*둬|놔둬|응|어|ㅇㅇ|ㅇㅋ|오케이|좋아|ok|okay|yes|y|n|no|go|proceed|run|allow|approve|approved|push|pr|merge|cancel|stop|abort|keep|later))[!.~?\s]*$/i;
// 굵게(**[작업]**)·코드(`[작업]`)로 감싼 태그도 태그로 본다. worker/claude_bridge.py의 WORK_TRIGGER_RE와 같아야 한다.
const CODING_ALREADY_TAGGED_RE = /(?:^|[\s*_`>(])(?:\[작업\]|\[task\]|\[코딩\]|\[코딩분업\]|\[분업코딩\]|\[coding-team\]|\/작업|\/work|\/코딩|\/coding|\/code|작업모드\s*:|코딩모드\s*:)(?=[\s*_`.,:!)]|$)/i;
const CODING_DIVISION_TAG_RE = /(?:^|[\s*_`>(])(?:\[코딩분업\]|\[분업코딩\]|\[coding-team\])(?=[\s*_`.,:!)]|$)/i;
const NEW_PROJECT_PREFIX = "new:";
const SAFE_NEW_PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CODING_TARGETS = ["muse_team", "claude", "antigravity"];

function getSelectedCodingTarget() {
  return CODING_TARGETS.includes(codingTarget) ? codingTarget : "muse_team";
}

function getCodingTargetLabel(target) {
  if (target === "claude") return "Claude";
  if (target === "antigravity") return "Antigravity";
  return "🤝 뮤즈 분업";
}

function formatCodingRepoDisplay(repoValue) {
  if (repoValue && repoValue.startsWith(NEW_PROJECT_PREFIX)) {
    return `✨ 새: ${repoValue.slice(NEW_PROJECT_PREFIX.length)}`;
  }
  return repoValue || "기본 저장소";
}

function formatCodingRepoTag(repoValue) {
  if (!repoValue) return "";
  if (repoValue.startsWith(NEW_PROJECT_PREFIX)) {
    const name = repoValue.slice(NEW_PROJECT_PREFIX.length).trim();
    return name ? `[새프로젝트:${name}]` : "";
  }
  return repoValue;
}

function promptNewProjectName() {
  const raw = window.prompt(
    "새로 만들 로컬 프로젝트 이름을 입력하세요 (영문·숫자·-·_, 예: my-memo-app):\n승인 후 자동으로 폴더와 git 저장소를 생성합니다."
  );
  if (!raw || !raw.trim()) return null;
  const clean = raw.trim();
  if (!SAFE_NEW_PROJECT_RE.test(clean) || clean.includes("..")) {
    setStatus("새 프로젝트 이름은 영문·숫자로 시작하고 영문·숫자·-·_·.만 1~64자로 입력해 주세요.");
    return null;
  }
  return clean;
}

function formatOutgoingCodingMessage(rawMessage) {
  const trimmed = String(rawMessage || "").trim();
  if (!bridgeWorkMode || !trimmed) return trimmed;
  const target = getSelectedCodingTarget();
  const hasLeadingMention = /^@\S+/.test(trimmed);
  const isOneOnOne = mode === "one-on-one";
  // @ 없이 보낸 글은 방에서 뮤즈에게만 간다. 뮤즈는 코드를 못 고치므로
  // Coding ON에서는 [작업]·승인 같은 답을 고른 코딩 비서에게 바로 보낸다.
  const codingMention = target === "antigravity" ? "@Antigravity" : "@Claude";
  if (CODING_SHORT_CONTROL_RE.test(withoutTaskId(trimmed))) {
    if (!hasLeadingMention && !isOneOnOne && (target === "claude" || target === "antigravity")) {
      return `${codingMention} ${trimmed}`;
    }
    return trimmed;
  }
  if (CODING_ALREADY_TAGGED_RE.test(trimmed)) {
    if (hasLeadingMention || isOneOnOne) return trimmed;
    if (CODING_DIVISION_TAG_RE.test(trimmed)) return `@뮤즈 ${trimmed}`;
    return `${codingMention} ${trimmed}`;
  }
  const repoTag = formatCodingRepoTag(codingRepo);
  const workTag = repoTag ? `[작업] ${repoTag}` : "[작업]";
  const divTag = repoTag ? `[코딩분업] ${repoTag}` : "[코딩분업]";

  const mentionMatch = trimmed.match(/^(@\S+)\s+([\s\S]*)$/);
  if (mentionMatch) {
    const who = mentionMatch[1];
    const body = mentionMatch[2].trim();
    if (/^@(?:뮤즈|muse)$/i.test(who)) {
      return `${who} ${divTag} ${body}`;
    }
    return `${who} ${workTag} ${body}`;
  }
  if (mode === "one-on-one" && (oneOnOneTarget === "claude" || oneOnOneTarget === "antigravity")) {
    return `${workTag} ${trimmed}`;
  }
  if (target === "claude") {
    return `@Claude ${workTag} ${trimmed}`;
  }
  if (target === "antigravity") {
    return `@Antigravity ${workTag} ${trimmed}`;
  }
  return `@뮤즈 ${divTag} ${trimmed}`;
}

// ---- 기기 사이 Coding ON/OFF 맞추기
// 켜짐·담당·저장소를 한 묶음으로 서버에 방마다 하나 둔다. 맥 앱의 CodingSync.swift와 같은 규칙이다.
const CODING_RETRY_MS = 5000;
const CODING_SEEN_KEY = "ai-office-coding-seen";
// 아직 못 전한 끄기가 끄려던 rev. 다시 열거나 다시 로그인해도 끄기를 지킨다. 방마다 따로 둔다
const codingOffKey = () => `ai-office-coding-off-pending:${codingRoom}`;
let codingRoom = "";
let codingSynced = false;   // 릴레이가 coding_mode를 아는가. 예전 릴레이면 이 기기에만 저장한다
let codingLoaded = false;   // 첫 피드를 받았는가
let codingRemote = null;    // 서버에 적힌 마지막 상태 {on, target, repo, new_project, device_id, platform, at, rev}
let codingDirty = false;    // 여기서 바꾼 것을 아직 서버에 못 적었다
let codingUndoOn = false;   // 못 전한 것이 사용자가 누른 끄기가 아니라, 실패한 켜기를 되돌리는 끄기다
let codingPushing = false;
let codingSkipped = null;   // 보내는 동안 피드로 온 상태. 다 보낸 뒤 더 새것이면 따른다
let codingRetryTimer = null;
let codingEpoch = 0;        // 로그아웃하면 올린다. 앞사람이 보낸 요청의 답이 늦게 와도 무시한다

function setCodingLocal({ on = bridgeWorkMode, target = codingTarget, repo = codingRepo }) {
  bridgeWorkMode = on;
  codingTarget = target;
  codingRepo = repo || codingRepo;
  localStorage.setItem("ai-office-cb-mode", on ? "work" : "read");
  localStorage.setItem("ai-office-cb-target", codingTarget);
  localStorage.setItem("ai-office-cb-repo", codingRepo);
  renderCodeBridgeSettings();
  renderCodingToggleBar();
  renderCodingSyncBar();
}

// 사용자가 이 기기에서 바꿨다
function changeCoding(change) {
  if (!codingLoaded) { // 서버 상태를 모르는 채로 켜거나 끄지 않는다
    showToast("서버에 연결한 뒤 바꿀 수 있어요");
    renderCodeBridgeSettings();
    return;
  }
  setCodingLocal(change);
  if (!codingSynced) return;
  codingDirty = true;
  codingUndoOn = false;
  if (bridgeWorkMode) localStorage.removeItem(codingOffKey());
  else localStorage.setItem(codingOffKey(), String(codingRemote.rev));
  pushCoding();
}

function applyRemoteCoding() {
  const { on, target, repo, new_project: isNew } = codingRemote; // 켠 적 없는 방이면 on과 rev만 있다
  setCodingLocal({ on, target, repo: isNew && repo ? NEW_PROJECT_PREFIX + repo : repo });
}

async function pushCoding() {
  if (codingPushing || !codingDirty) return;
  clearTimeout(codingRetryTimer);
  codingPushing = true;
  const epoch = codingEpoch;
  try {
    while (codingDirty) { // 보내는 사이 또 바꿨으면 마지막 상태를 다시 보낸다
      codingDirty = false;
      const isNew = codingRepo.startsWith(NEW_PROJECT_PREFIX);
      const res = await api("/api/chat/coding-mode", {
        method: "POST",
        body: JSON.stringify({
          on: bridgeWorkMode, target: getSelectedCodingTarget(),
          repo: isNew ? codingRepo.slice(NEW_PROJECT_PREFIX.length) : codingRepo, new_project: isNew,
          device_id: DEVICE_ID, platform: DEVICE_PLATFORM, base_rev: codingRemote.rev,
          undo: !bridgeWorkMode && codingUndoOn,
        }),
      });
      if (epoch !== codingEpoch) return;
      codingRemote = res.coding_mode;
      codingRetryTimer = null;
      if (!codingDirty) localStorage.removeItem(codingOffKey());
      // 거절됐으면 그사이 또 누른 켜기도 보내지 않는다. 그사이 누른 끄기는 보낸다
      if (!res.ok && (!codingDirty || bridgeWorkMode)) {
        codingDirty = false;
        applyRemoteCoding();
        showToast("다른 기기에서 먼저 바꿔서 그 상태로 맞췄어요. 바꾸려면 다시 눌러 주세요");
      }
      renderCodingSyncBar();
    }
  } catch (err) {
    if (epoch !== codingEpoch) return;
    const refused = err.status >= 400 && err.status < 500 && err.status !== 429; // 다시 보내도 같다
    codingDirty = false;
    if (bridgeWorkMode) {
      applyRemoteCoding();
      showToast(`서버에 전하지 못해 Coding 설정을 되돌렸어요 (${err.message})`);
      // 답만 못 받았고 서버에는 켜졌을 수 있다. 되돌린 결과가 꺼짐이면 서버에도 확실히 끈다
      codingUndoOn = true;
      if (!refused && !bridgeWorkMode) retryCodingOff();
    } else if (refused) {
      codingRetryTimer = null;
      localStorage.removeItem(codingOffKey());
      showToast(`Coding 설정을 다른 기기에 전하지 못했어요 (${err.message})`);
    } else {
      if (!codingRetryTimer) showToast("이 기기의 Coding은 꺼 두었어요. 다른 기기에는 연결되면 전할게요");
      retryCodingOff();
    }
  } finally {
    if (epoch === codingEpoch) {
      codingPushing = false;
      const skipped = codingSkipped;
      codingSkipped = null;
      if (skipped) syncCodingFromFeed({ coding_mode: skipped });
    }
  }
}

function retryCodingOff() {
  codingDirty = true;
  codingRetryTimer = setTimeout(pushCoding, CODING_RETRY_MS);
  localStorage.setItem(codingOffKey(), String(codingRemote.rev));
}

function syncCodingFromFeed(data) {
  const firstFeed = !codingLoaded;
  codingLoaded = true;
  codingSynced = "coding_mode" in data;
  if (data.room) codingRoom = data.room;
  if (!codingSynced) {
    codingRemote = null;
    if (firstFeed) setCodingLocal({ on: localStorage.getItem("ai-office-cb-mode") === "work" });
    return;
  }
  const next = data.coding_mode;
  if (codingPushing) { codingSkipped = next; return; }
  const first = !codingRemote; // 열어 둔 채로 릴레이가 새로 배포된 때도 처음이다
  // 이미 아는 것보다 오래된 답이면 지금 화면을 그대로 둔다
  if (!first && next.rev <= codingRemote.rev) return;
  const wasOn = bridgeWorkMode;
  codingRemote = next;
  if (codingDirty) {
    if (!codingUndoOn || next.device_id === DEVICE_ID) return; // 여기서 끈 것을 먼저 전한다
    // 다른 기기가 새로 정했다. 되돌리기로 덮지 않고 따른다 (늦게 온 내 켜기는 서버가 거절한다)
    clearTimeout(codingRetryTimer);
    codingRetryTimer = null;
    codingDirty = false;
  }
  applyRemoteCoding();
  if (!first) {
    if (wasOn && !bridgeWorkMode) showToast(`${codingDeviceName()}에서 Coding을 껐어요`);
    return;
  }
  // 지난번에 못 전한 끄기. 그 뒤로 다른 기기가 바꾸지 않았을 때만 지킨다
  const pendingOff = localStorage.getItem(codingOffKey());
  localStorage.removeItem(codingOffKey());
  if (pendingOff && (pendingOff === String(next.rev) || next.device_id === DEVICE_ID)) changeCoding({ on: false });
}

function resetCodingSync() {
  clearTimeout(codingRetryTimer);
  codingRetryTimer = codingRemote = codingSkipped = null;
  codingSynced = codingLoaded = codingDirty = codingPushing = false;
  codingEpoch += 1;
  setCodingLocal({ on: false }); // 다음에 로그인하는 사람의 방으로 번지지 않게 한다
}

function codingDeviceName() {
  return DEVICE_NAMES[codingRemote?.platform] || "다른 기기";
}

// 다른 기기에서 켠 것임을 입력창 위에 알린다
function renderCodingSyncBar() {
  const bar = $("#coding-sync-bar");
  if (!bar) return;
  const show = bridgeWorkMode && codingRemote?.on && codingRemote.device_id !== DEVICE_ID
    && String(codingRemote.rev) !== localStorage.getItem(CODING_SEEN_KEY);
  bar.hidden = !show;
  if (show) {
    $("#coding-sync-text").textContent = `${codingDeviceName()}에서 Coding을 켰어요. 여기서 보내는 글도 작업 지시가 돼요`;
  }
}

$("#coding-sync-off")?.addEventListener("click", () => changeCoding({ on: false }));
$("#coding-sync-close")?.addEventListener("click", () => {
  localStorage.setItem(CODING_SEEN_KEY, String(codingRemote?.rev || ""));
  renderCodingSyncBar();
});

function fillRepoButton(btn, name, selected) {
  const label = document.createElement("span");
  label.textContent = name;
  btn.append(label);
  if (!selected) return;
  const check = document.createElement("span");
  check.className = "coding-pop-check";
  check.textContent = "✓";
  btn.append(check);
}

let codingMenuOpen = false;
let codingMenuDismissBound = false;

function closeCodingMenu() {
  if (!codingMenuOpen) return;
  codingMenuOpen = false;
  const wrap = $("#coding-menu-wrap");
  const pop = $("#coding-menu-popover");
  const btn = $("#coding-toggle-btn");
  if (wrap) wrap.classList.remove("is-open");
  if (pop) pop.hidden = true;
  if (btn) btn.setAttribute("aria-expanded", "false");
}

function renderCodingToggleBar() {
  const wrap = $("#coding-menu-wrap");
  const btn = $("#coding-toggle-btn");
  const lbl = $("#coding-toggle-label");
  const pop = $("#coding-menu-popover");
  const composer = $("#composer");
  const input = $("#input");
  const repos = loadBridgeRepos();
  const activeRepo = codingRepo;
  const isNewProj = activeRepo.startsWith(NEW_PROJECT_PREFIX);
  const activeTarget = getSelectedCodingTarget();
  const repoDisp = formatCodingRepoDisplay(activeRepo);
  const targetDisp = getCodingTargetLabel(activeTarget);

  if (!codingMenuDismissBound && wrap) {
    codingMenuDismissBound = true;
    document.addEventListener("click", (ev) => {
      if (!codingMenuOpen) return;
      if (!wrap.contains(ev.target)) closeCodingMenu();
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") closeCodingMenu();
    });
  }

  if (wrap) wrap.classList.toggle("is-open", codingMenuOpen);
  if (btn) {
    btn.disabled = !codingLoaded;
    btn.classList.toggle("is-on", bridgeWorkMode);
    btn.setAttribute("aria-expanded", String(codingMenuOpen));
  }
  if (lbl) {
    lbl.textContent = bridgeWorkMode ? `Coding ON · ${repoDisp}` : "Coding";
  }
  if (composer) {
    composer.classList.toggle("is-coding-mode", bridgeWorkMode);
  }
  if (input) {
    input.placeholder = bridgeWorkMode
      ? `${targetDisp} · ${repoDisp} 코딩 지시 입력`
      : "지시를 입력하세요 (@이름 · @전체)";
  }

  if (!pop) return;
  pop.innerHTML = "";
  pop.hidden = !codingMenuOpen;

  // 1) 코딩 모드 ON / OFF 토글 행
  const toggleRow = document.createElement("button");
  toggleRow.type = "button";
  toggleRow.className = "coding-pop-toggle-row";
  toggleRow.innerHTML = `
    <span class="coding-pop-toggle-text">
      <strong>코딩 모드</strong>
      <small>${bridgeWorkMode ? "전송 시 코딩 모드로 자동 실행" : "꺼짐 · 일반 대화 모드"}${codingSynced ? "<br>내 기기 모두에 적용돼요" : ""}</small>
    </span>
    <span class="coding-switch ${bridgeWorkMode ? "is-on" : ""}" aria-hidden="true"><span></span></span>
  `;
  toggleRow.addEventListener("click", () => {
    changeCoding({ on: !bridgeWorkMode });
    const t = getSelectedCodingTarget();
    const rDisp = formatCodingRepoDisplay(codingRepo);
    setStatus(
      bridgeWorkMode
        ? (t === "muse_team"
            ? `🤝 코딩 분업 ON (${rDisp}) — 뮤즈가 Claude·Antigravity 역할을 나눠 계획을 제안해요.`
            : `💻 코딩 작업모드 ON (${getCodingTargetLabel(t)} · ${rDisp}) — 전용 브랜치에서 바로 작업해요.`)
        : "코딩 작업모드 OFF — 일반 대화로 돌아왔어요."
    );
  });
  pop.appendChild(toggleRow);

  // 2) 담당 선택 (기본: 뮤즈 분업)
  const targetSec = document.createElement("div");
  targetSec.className = "coding-pop-section";
  targetSec.textContent = "코딩 담당";
  pop.appendChild(targetSec);

  const targetRow = document.createElement("div");
  targetRow.className = "coding-pop-targets";
  for (const t of CODING_TARGETS) {
    const tBtn = document.createElement("button");
    tBtn.type = "button";
    tBtn.className = "coding-pop-chip" + (t === activeTarget ? " is-active" : "");
    tBtn.textContent = getCodingTargetLabel(t);
    tBtn.addEventListener("click", () => {
      changeCoding({ on: true, target: t });
      setStatus(
        t === "muse_team"
          ? `🤝 코딩 담당: 뮤즈 분업 (${formatCodingRepoDisplay(codingRepo)})`
          : `💻 코딩 담당: ${getCodingTargetLabel(t)} (${formatCodingRepoDisplay(codingRepo)})`
      );
    });
    targetRow.appendChild(tBtn);
  }
  pop.appendChild(targetRow);

  // 3) 저장소 목록 + 새 프로젝트 만들기
  const repoSec = document.createElement("div");
  repoSec.className = "coding-pop-section";
  repoSec.textContent = "대상 저장소";
  pop.appendChild(repoSec);

  const repoList = document.createElement("div");
  repoList.className = "coding-pop-repos";
  if (isNewProj) {
    const curNewBtn = document.createElement("button");
    curNewBtn.type = "button";
    curNewBtn.className = "coding-pop-repo-item is-active";
    fillRepoButton(curNewBtn, formatCodingRepoDisplay(activeRepo), true);
    curNewBtn.addEventListener("click", () => closeCodingMenu());
    repoList.appendChild(curNewBtn);
  }
  for (const r of repos) {
    const rBtn = document.createElement("button");
    rBtn.type = "button";
    const isSel = !isNewProj && activeRepo === r;
    rBtn.className = "coding-pop-repo-item" + (isSel ? " is-active" : "");
    fillRepoButton(rBtn, r, isSel);
    rBtn.addEventListener("click", () => {
      changeCoding({ on: true, repo: r });
      closeCodingMenu();
      $("#input")?.focus();
    });
    repoList.appendChild(rBtn);
  }
  pop.appendChild(repoList);

  const footerActions = document.createElement("div");
  footerActions.className = "coding-pop-actions";

  const newProjBtn = document.createElement("button");
  newProjBtn.type = "button";
  newProjBtn.className = "coding-pop-action-btn is-primary";
  newProjBtn.textContent = "✨ + 새 프로젝트 만들기…";
  newProjBtn.addEventListener("click", () => {
    closeCodingMenu();
    const clean = promptNewProjectName();
    if (clean) {
      changeCoding({ on: true, repo: NEW_PROJECT_PREFIX + clean });
      setStatus(`✨ 새 프로젝트 '${clean}' 선택됨 — 지시 후 승인하시면 로컬 git 저장소가 자동 생성됩니다.`);
      $("#input")?.focus();
    }
  });
  footerActions.appendChild(newProjBtn);

  const addRepoBtn = document.createElement("button");
  addRepoBtn.type = "button";
  addRepoBtn.className = "coding-pop-action-btn";
  addRepoBtn.textContent = "+ 기존 저장소 이름 추가…";
  addRepoBtn.addEventListener("click", () => {
    closeCodingMenu();
    const custom = window.prompt("연결할 로컬 git 저장소 이름을 입력하세요 (예: MyRepo):");
    if (custom && custom.trim()) {
      const clean = custom.trim().replace(/\s+/g, "");
      saveCustomBridgeRepo(clean);
      changeCoding({ repo: clean });
    }
  });
  footerActions.appendChild(addRepoBtn);
  pop.appendChild(footerActions);
}

document.querySelectorAll('input[name="cb-mode"]').forEach((el) => {
  el.addEventListener("change", () => {
    if (!el.checked) return;
    changeCoding({ on: el.value === "work" });
  });
});

$("#cb-repo-select")?.addEventListener("change", (ev) => {
  const sel = ev.target;
  if (sel.value === "__add__") {
    const custom = window.prompt("연결할 로컬 git 저장소 이름을 입력하세요 (예: MyRepo):");
    if (custom && custom.trim()) {
      const clean = custom.trim().replace(/\s+/g, "");
      saveCustomBridgeRepo(clean);
      changeCoding({ repo: clean });
    } else {
      renderCodeBridgeSettings();
    }
    return;
  }
  changeCoding({ repo: sel.value });
});

$("#coding-toggle-btn")?.addEventListener("click", (ev) => {
  ev.stopPropagation();
  closeModelMenu();
  codingMenuOpen = !codingMenuOpen;
  renderCodingToggleBar();
});

$("#cb-insert-btn")?.addEventListener("click", () => {
  if (settingsDialog?.open) settingsDialog.close();
  applyCodeBridgePrefix();
});

renderCodeBridgeSettings();
renderCodingToggleBar();
