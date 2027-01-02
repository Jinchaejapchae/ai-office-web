"use strict";

// 결론 카드와 안건.

// ------------------------------------------------------------------ 결론 카드

function approvalText(value) {
  if (value === true) return "필요";
  if (typeof value === "string" && value.trim()) return value;
  return "불필요";
}

function conclList(el, lines) {
  el.innerHTML = "";
  if (!lines.length) {
    const span = document.createElement("span");
    span.className = "brief-empty";
    span.textContent = "없음";
    el.appendChild(span);
    return;
  }
  const ul = document.createElement("ul");
  for (const line of lines) {
    const li = document.createElement("li");
    li.textContent = line;
    ul.appendChild(li);
  }
  el.appendChild(ul);
}

$("#conclusion-toggle").addEventListener("click", () => {
  conclusionExpanded = !conclusionExpanded;
  sessionStorage.setItem("ai-office-conclusion-expanded",
    conclusionExpanded ? "1" : "");
  renderConclusion({ latest_conclusion: lastConclusion, ended_meetings: lastEndedMeetings });
});

let lastConclusion = null;
let lastEndedMeetings = [];

function renderConclusion(data) {
  lastConclusion = data.latest_conclusion || null;
  lastEndedMeetings = data.ended_meetings || [];
  const card = data.latest_conclusion;
  const ended = data.ended_meetings || [];
  const lastEnded = ended[ended.length - 1];
  const missing = !!(lastEnded && lastEnded.conclusion_missing &&
    (!card || card.meeting_id !== lastEnded.meeting_id));
  const section = $("#conclusion");
  section.hidden = !card && !missing;
  // 기본 한 줄 접힘: 대화창을 좁히지 않게. 펼침 선택은 세션에 유지.
  $("#conclusion-grid").hidden = !card || !conclusionExpanded;
  $("#conclusion-toggle").setAttribute("aria-expanded",
    String(!!card && conclusionExpanded));
  $("#conclusion-arrow").textContent =
    card && conclusionExpanded ? "▾" : "▸";
  $("#conclusion-missing").hidden = !missing;
  if (!card) {
    $("#conclusion-approval").hidden = true;
    $("#conclusion-summary").textContent = "";
    $("#conclusion-meta").textContent = "";
    return;
  }
  const needApproval = card.approval_needed === true ||
    (typeof card.approval_needed === "string" && card.approval_needed.trim() !== "");
  $("#conclusion-approval").hidden = !needApproval;
  section.classList.toggle("needs-approval", needApproval);
  $("#conclusion-summary").textContent = conclusionExpanded ? "" :
    snippet((card.decided || [])[0] || (card.held || [])[0] || "", 60);
  $("#conclusion-meta").textContent =
    `${NAMES[card.source] || card.source} · ${fmtTime(card.created_at)}`;
  conclList($("#concl-decided"), card.decided || []);
  conclList($("#concl-held"), card.held || []);
  conclList($("#concl-owners"),
    Object.entries(card.owners || {}).map(([k, v]) => `${k} — ${v}`));
  const approvalEl = $("#concl-approval");
  approvalEl.innerHTML = "";
  const span = document.createElement("span");
  span.className = needApproval ? "approval-yes" : "brief-empty";
  span.textContent = approvalText(card.approval_needed);
  approvalEl.appendChild(span);
  updateInfoBadge();
}

function conclusionFeedCard(item) {
  const c = item.conclusion || {};
  const card = document.createElement("div");
  card.className = "conclusion-card";
  const title = document.createElement("div");
  title.className = "summary-title";
  title.textContent = `📌 결론 카드 · ${NAMES[item.source] || item.source} · ${fmtTime(item.created_at)}`;
  const body = document.createElement("div");
  body.className = "summary-body";
  body.textContent =
    `결정된 것: ${(c.decided || []).join(" / ") || "없음"}\n` +
    `보류된 것: ${(c.held || []).join(" / ") || "없음"}\n` +
    `담당자: ${Object.entries(c.owners || {}).map(([k, v]) => `${k}=${v}`).join(", ") || "없음"}\n` +
    `대표님 승인 필요: ${approvalText(c.approval_needed)}`;
  card.append(title, body,
    replyButton(item, "결론 카드",
      (c.decided || []).join(" / ") || "결론 카드"));
  return card;
}

// ------------------------------------------------------------------ 안건

const AGENDA_STATUS = { waiting: "대기", active: "진행", done: "완료" };
const AGENDA_NEXT = { waiting: "active", active: "done", done: "waiting" };

// 안건 접기: 기본 접힘(대화창 최대 확보), 사용자가 펼친 적 있으면 그 선택 유지
function setAgendaCollapsed(collapsed) {
  $("#agenda-body").hidden = collapsed;
  $("#agenda-toggle").setAttribute("aria-expanded", String(!collapsed));
  $("#agenda-arrow").textContent = collapsed ? "▸" : "▾";
}
$("#agenda-toggle").addEventListener("click", () => {
  const collapsed = !$("#agenda-body").hidden;
  setAgendaCollapsed(collapsed);
  localStorage.setItem("ai-office-agenda-collapsed", collapsed ? "1" : "0");
});
if (localStorage.getItem("ai-office-agenda-collapsed") === "1") {
  setAgendaCollapsed(true);
} else {
  setAgendaCollapsed(false);
}

function renderAgendas(agendas) {
  lastAgendas = agendas;
  if (selectedAgendaId &&
      !agendas.some((a) => a.id === selectedAgendaId && a.status !== "done")) {
    selectedAgendaId = null;
  }
  $("#agenda-count").textContent = agendas.length ? `${agendas.length}건` : "";
  const list = $("#agenda-list");
  list.innerHTML = "";
  if (!agendas.length) {
    const li = document.createElement("li");
    li.className = "agenda-empty";
    li.textContent = "등록된 안건이 없습니다. 아래에서 추가하세요.";
    list.appendChild(li);
  }
  for (const agenda of agendas) {
    const li = document.createElement("li");
    li.className = "agenda-item" +
      (agenda.id === selectedAgendaId ? " selected" : "");
    const badge = document.createElement("span");
    badge.className = `agenda-status ${agenda.status}`;
    badge.textContent = AGENDA_STATUS[agenda.status] || agenda.status;
    const title = document.createElement("span");
    title.className = "agenda-title";
    title.textContent = agenda.title;
    const pick = document.createElement("button");
    pick.type = "button";
    pick.className = "tool agenda-pick";
    pick.textContent = agenda.id === selectedAgendaId
      ? "선택됨 ✓" : "이 안건으로 회의";
    pick.disabled = agenda.status === "done";
    pick.addEventListener("click", () => {
      selectedAgendaId = agenda.id === selectedAgendaId ? null : agenda.id;
      renderAgendas(lastAgendas);
      if (selectedAgendaId) $("#input").focus();
    });
    const cycle = document.createElement("button");
    cycle.type = "button";
    cycle.className = "tool agenda-cycle";
    cycle.textContent = `${AGENDA_STATUS[AGENDA_NEXT[agenda.status]]}으로`;
    cycle.addEventListener("click", async () => {
      try {
        const data = await api("/api/chat/agenda/status", {
          method: "POST",
          body: JSON.stringify({ id: agenda.id,
                                 status: AGENDA_NEXT[agenda.status] }),
        });
        renderAgendas(data.agendas || []);
      } catch (err) { setStatus(err.message); }
    });
    li.append(badge, title, pick, cycle);
    list.appendChild(li);
  }
  const selected = agendas.find((a) => a.id === selectedAgendaId);
  const label = $("#agenda-selected");
  const banner = $("#agenda-selected-banner");
  if (label) {
    label.hidden = !selected;
    label.textContent = selected ? `선택한 안건: ${selected.title}` : "";
  }
  if (banner) banner.hidden = !selected;
  updateInfoBadge();
}

$("#agenda-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("#agenda-input");
  const title = input.value.trim();
  if (!title) return;
  try {
    const data = await api("/api/chat/agenda", {
      method: "POST", body: JSON.stringify({ title }),
    });
    input.value = "";
    renderAgendas(data.agendas || []);
    setStatus("안건을 추가했어요.");
  } catch (err) { setStatus(err.message); }
});
