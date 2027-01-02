"use strict";

// 비서 상태 배지, 한도, 모델 사용량.

// 비서 상태 배지: 설정에서 선택한 기본+추가 비서를 대화창 상단에 실시간 표시
const CORE_STATUS_AGENTS = ["muse", "gemini", "claude", "antigravity"];

function visibleStatusAgents(data) {
  const active = new Set();
  if (mode === "one-on-one" && oneOnOneTarget) {
    active.add(oneOnOneTarget);
  } else {
    const picked = selectedParticipants();
    (picked.length ? picked : CORE_STATUS_AGENTS).forEach((id) => active.add(id));
  }
  const items = (data && data.items) || [];
  for (const it of items) {
    if (it && it.status === "pending" && it.source && it.source !== "web") {
      active.add(it.source);
    }
  }
  return ALL_AGENT_ORDER.filter((id) => active.has(id));
}

function agentStatusSummary(name, data) {
  const status = (data && data.agent_status) || {};
  const items = (data && data.items) || [];
  const entry = status[name] || {};
  const busy = items.some((i) => i.source === name && i.status === "pending");
  if (entry.status === "quota_exceeded") {
    let label = "한도 소진";
    const cd = fmtCountdown(entry.reset_at);
    if (cd) label += ` · ${cd}`;
    return { label, cls: "is-quota" };
  }
  if (busy) return { label: "응답 중", cls: "is-busy" };
  if (entry.status === "ok" || items.some((i) => i.source === name && i.status === "done")) {
    return { label: "연결됨", cls: "is-ok" };
  }
  return { label: "미연결", cls: "is-off" };
}

function isAgentConnected(name, data = lastStatusData) {
  const { cls } = agentStatusSummary(name, data);
  return cls === "is-ok" || cls === "is-busy";
}

function promptAgentConnectRequest(agentId) {
  const label = NAMES[agentId] || agentId;
  setStatus(`🔌 ${label} 모델이 현재 미연결 상태입니다. 먼저 연결해 주세요!`);
  openAgentConnect(agentId);
}

function insertAgentMention(name) {
  if (!isAgentConnected(name, lastStatusData)) {
    promptAgentConnectRequest(name);
    return;
  }
  const input = $("#input");
  if (!input) return;
  const item = MENTION_ITEMS.find((m) => m.id === name);
  const tag = item ? item.insert : `@${NAMES[name] || name} `;
  const cur = input.value;
  const prefix = cur && !/\s$/.test(cur) ? " " : "";
  input.value = cur + prefix + tag;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

function openAgentConnect(agentId) {
  const sel = $("#connect-agent-select");
  if (sel && agentId) {
    sel.value = agentId;
    applyDefaultConnectMethod(agentId);
  }
  renderAgentConnectPanel();
  selectSettingsPane("connect", { drill: isMobileSettingsWidth() });
  if (settingsDialog && !settingsDialog.open) settingsDialog.showModal();
  const sec = $("#agent-connect-section");
  if (sec) sec.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function fmtCountdown(resetAt) {
  if (!resetAt) return "";
  const t = new Date(resetAt).getTime();
  if (Number.isNaN(t)) return "";
  const diff = t - Date.now();
  if (diff <= 0) return "초기화 예정 시각 지남";
  const mins = Math.round(diff / 60000);
  if (mins < 60) return `약 ${mins}분 후 초기화`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `약 ${hours}시간 ${mins % 60}분 후 초기화`;
  return `약 ${Math.round(hours / 24)}일 후 초기화`;
}

const USAGE_WINDOW_LABELS = {
  five_hour: "5시간 한도",
  seven_day: "주간 한도",
  seven_day_opus: "주간 Opus 한도",
  seven_day_sonnet: "주간 Sonnet 한도",
  primary: "짧은 한도",
  secondary: "주간 한도",
  daily: "하루 한도",
  monthly: "이달 한도",
  other: "한도",
};

function fmtTokenCount(n) {
  const v = Number(n) || 0;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${Math.round(v / 1e3)}K`;
  return String(v);
}

// 모델 메뉴 옆 사용량: CLI가 알려 준 한도가 있으면 남은 %, 없으면 오늘 답한 횟수와 토큰.
function modelUsageInfo(name, data = lastStatusData) {
  const usage = ((data && data.agent_usage) || {})[name];
  const status = ((data && data.agent_status) || {})[name] || {};
  const limits = (usage && Array.isArray(usage.limits) ? usage.limits : [])
    .filter((l) => l && Number.isFinite(Number(l.used_percent)));
  if (limits.length) {
    const worst = limits.reduce((a, b) => (Number(b.used_percent) > Number(a.used_percent) ? b : a));
    const left = Math.max(0, Math.round(100 - Number(worst.used_percent)));
    const parts = [USAGE_WINDOW_LABELS[worst.window] || "한도"];
    const cd = fmtCountdown(worst.resets_at);
    if (cd) parts.push(cd);
    return { bar: left, text: left <= 0 ? "한도 소진" : `${left}% 남음`, sub: parts.join(" · "), low: left <= 15 };
  }
  if (status.status === "quota_exceeded") {
    return { bar: 0, text: "한도 소진", sub: fmtCountdown(status.reset_at) || "초기화 시각 모름", low: true };
  }
  const today = usage && usage.today;
  if (today) {
    // 보고가 있으면 아직 답하지 않은 날(0회)도 앱을 열자마자 줄을 보여 준다.
    const tokens = (Number(today.input_tokens) || 0) + (Number(today.output_tokens) || 0);
    return {
      bar: null,
      text: `오늘 ${Number(today.calls) || 0}회`,
      sub: tokens > 0 ? `오늘 토큰 ${fmtTokenCount(tokens)}` : "남은 한도는 알려 주지 않는 모델",
      low: false,
    };
  }
  return null;
}

function createModelUsage(info) {
  const box = document.createElement("span");
  box.className = "model-menu-usage" + (info.low ? " is-low" : "");
  const line = document.createElement("span");
  line.className = "model-menu-usage-line";
  const sub = document.createElement("span");
  sub.className = "model-menu-usage-sub";
  sub.textContent = info.sub;
  const val = document.createElement("span");
  val.className = "model-menu-usage-value";
  val.textContent = info.text;
  line.appendChild(sub);
  line.appendChild(val);
  box.appendChild(line);
  if (info.bar !== null) {
    const track = document.createElement("span");
    track.className = "model-menu-usage-track";
    track.setAttribute("role", "progressbar");
    track.setAttribute("aria-label", `남은 한도 ${info.bar}%`);
    track.setAttribute("aria-valuemin", "0");
    track.setAttribute("aria-valuemax", "100");
    track.setAttribute("aria-valuenow", String(info.bar));
    const fill = document.createElement("span");
    fill.className = "model-menu-usage-fill";
    fill.style.width = `${info.low && info.bar === 0 ? 100 : info.bar}%`;
    track.appendChild(fill);
    box.appendChild(track);
  }
  return box;
}

let modelMenuOpen = false;
let modelMenuDismissBound = false;

function closeModelMenu() {
  if (!modelMenuOpen) return;
  modelMenuOpen = false;
  const wrap = $("#agent-status-bar .model-menu-wrap");
  const pop = $("#agent-status-bar .model-menu-popover");
  const trig = $("#agent-status-bar .model-menu-trigger");
  if (wrap) wrap.classList.remove("is-open");
  if (pop) pop.hidden = true;
  if (trig) trig.setAttribute("aria-expanded", "false");
}

function renderAgentStatus(data) {
  if (data) lastStatusData = data;
  const bar = $("#agent-status-bar");
  if (!bar) return;
  if (!modelMenuDismissBound) {
    modelMenuDismissBound = true;
    document.addEventListener("click", (ev) => {
      if (!modelMenuOpen) return;
      if (!bar.contains(ev.target)) closeModelMenu();
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") closeModelMenu();
    });
  }
  const agents = visibleStatusAgents(lastStatusData);
  const connected = [];
  const offline = [];
  let anyBusy = false;
  for (const name of agents) {
    const summary = agentStatusSummary(name, lastStatusData);
    if (summary.cls === "is-busy") anyBusy = true;
    if (summary.cls === "is-ok" || summary.cls === "is-busy") {
      connected.push({ name, ...summary });
    } else {
      offline.push({ name, ...summary });
    }
  }

  const menuScroll = bar.querySelector(".model-menu-popover")?.scrollTop || 0;
  bar.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.className = "model-menu-wrap" + (modelMenuOpen ? " is-open" : "");

  const trig = document.createElement("button");
  trig.type = "button";
  trig.className = "model-menu-trigger" + (anyBusy ? " is-busy" : "");
  trig.setAttribute("aria-haspopup", "menu");
  trig.setAttribute("aria-expanded", String(modelMenuOpen));
  trig.title = "연결된 모델 보기 · 클릭해서 @멘션 또는 연결 설정";

  const trigDot = document.createElement("span");
  trigDot.className = "agent-status-dot";
  if (anyBusy) trigDot.style.background = "var(--warning, #f59e0b)";
  else if (connected.length > 0) trigDot.style.background = "var(--success, #22c55e)";
  trig.appendChild(trigDot);

  const trigLabel = document.createElement("span");
  trigLabel.textContent = connected.length > 0 ? `모델 ${connected.length}` : "모델";
  trig.appendChild(trigLabel);

  const trigArrow = document.createElement("span");
  trigArrow.className = "model-menu-arrow";
  trigArrow.setAttribute("aria-hidden", "true");
  trigArrow.textContent = "›";
  trig.appendChild(trigArrow);

  const pop = document.createElement("div");
  pop.className = "model-menu-popover";
  pop.setAttribute("role", "menu");
  pop.hidden = !modelMenuOpen;

  const appendGroup = (title, list) => {
    if (!list.length) return;
    const sec = document.createElement("div");
    sec.className = "model-menu-section";
    sec.textContent = title;
    pop.appendChild(sec);
    for (const item of list) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `model-menu-item ${item.cls}`;
      btn.setAttribute("role", "menuitem");
      btn.appendChild(createAgentBadge(item.name, "agent-badge-xs"));
      const dot = document.createElement("span");
      dot.className = "agent-status-dot";
      if (item.cls === "is-ok") dot.style.background = "var(--success, #22c55e)";
      else if (item.cls === "is-busy") dot.style.background = "var(--warning, #f59e0b)";
      btn.appendChild(dot);
      const nm = document.createElement("span");
      nm.textContent = NAMES[item.name] || item.name;
      btn.appendChild(nm);
      const meta = document.createElement("span");
      meta.className = "model-menu-item-meta";
      meta.textContent = item.cls === "is-ok" ? "@멘션" : (item.cls === "is-off" ? "연결" : item.label);
      btn.appendChild(meta);
      let usageInfo = item.cls === "is-off" ? null : modelUsageInfo(item.name, lastStatusData);
      if (usageInfo && item.name === "muse") {
        // 뮤즈는 따로 한도가 없고, 실제로 답한 모델(via)의 한도를 같이 보여 준다.
        const via = (((lastStatusData && lastStatusData.agent_usage) || {}).muse || {}).via;
        const viaLabel = { claude: "Claude", gemini: "Gemini", antigravity: "Antigravity", gpt: "ChatGPT" }[via] || "";
        if (viaLabel) {
          usageInfo = { ...usageInfo, sub: usageInfo.bar === null ? `${viaLabel}로 답해요` : `${viaLabel} · ${usageInfo.sub}` };
        }
      }
      if (usageInfo) {
        btn.classList.add("has-usage");
        btn.appendChild(createModelUsage(usageInfo));
      }
      btn.addEventListener("click", () => {
        closeModelMenu();
        if (item.cls === "is-off") {
          promptAgentConnectRequest(item.name);
        } else {
          insertAgentMention(item.name);
        }
      });
      pop.appendChild(btn);
    }
  };

  appendGroup("연결된 모델", connected);
  appendGroup("미연결 모델", offline);
  if (!connected.length && !offline.length) {
    const empty = document.createElement("div");
    empty.className = "model-menu-section";
    empty.textContent = "표시할 모델 없음";
    pop.appendChild(empty);
  }

  trig.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (typeof closeCodingMenu === "function") closeCodingMenu();
    modelMenuOpen = !modelMenuOpen;
    wrap.classList.toggle("is-open", modelMenuOpen);
    pop.hidden = !modelMenuOpen;
    trig.setAttribute("aria-expanded", String(modelMenuOpen));
  });

  wrap.appendChild(trig);
  wrap.appendChild(pop);
  bar.appendChild(wrap);
  bar.hidden = false;
  pop.scrollTop = menuScroll; // 피드가 새로 올 때마다 다시 만들어도 보던 자리를 지킨다

  const notice = $("#operator-notice");
  if (notice) {
    notice.textContent = (lastStatusData && lastStatusData.operator_notice) || "";
    notice.hidden = !(lastStatusData && lastStatusData.operator_notice);
  }
  renderAgentConnectPanel();
}
