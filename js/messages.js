"use strict";

// 말풍선, 날짜, 답글.

function renderFeed(data, opts = {}) {
  const items = data.items || [];
  if (typeof data.archived_sessions_count === "number") {
    archivedSessionsCount = data.archived_sessions_count;
  }
  renderAgentStatus(data);
  lastItems = items;
  itemsById = new Map(items.map((i) => [i.id, i]));
  renderSessions(data.sessions || []);
  remoteSession = data.active_session || null;
  renderSessionMoveBar();
  renderBriefing(data);
  renderConclusion(data);
  renderAgendas(data.agendas || []);
  if (Array.isArray(data.deleted_artifacts)) {
    serverDeletedArtifactIds.clear();
    for (const id of data.deleted_artifacts) serverDeletedArtifactIds.add(String(id));
  }
  renderActivityTray(items);
  renderApprovalBar();
  renderWorkspace(items);
  const feed = $("#feed");
  const { addedNewNode, newestAgentNode } = syncFeedNodes(feed, items);
  // 대화가 하나도 없으면 빈 화면 가운데에 첫 질문을 띄운다
  feed.classList.toggle("is-empty", !feed.firstChild);

  const active = data.active_meetings || [];
  activeMeetingId = active.length ? active[active.length - 1].meeting_id : null;
  $("#turn-row").hidden = !activeMeetingId;
  $("#extend-btn").hidden = true;
  $("#end-btn").hidden = !activeMeetingId;
  if (active.length) {
    const m = active[active.length - 1];
    const names = (m.participants || []).map((p) => NAMES[p] || p).join(" · ");
    if (m.mode === "free") {
      const queue = (m.claim_queue || []).map((p) => `✋ ${NAMES[p] || p}`).join(" → ");
      const mentioned = (m.mentioned || []).map((p) => `@${NAMES[p] || p}`).join(" ");
      let state = queue ? `발언 큐: ${queue}` :
        (mentioned ? `${mentioned} 호출 대기 중` : "대기 중");
      setStatus(`💬 자유 토론 (${names}) — ${state}`);
    } else {
      setStatus(`🤝 순서제 회의 (${names}) — 다음 답변을 기다려요`);
    }
  } else {
    setStatus("");
  }
  if (!opts.preserveScroll) {
    scrollFeedToBottomIfPinned(false, addedNewNode, newestAgentNode);
  }
}

// 읽음 처리: 같은 항목을 5초마다 다시 보내지 않고, 실패하면 다음에 다시 보낸다
function ackItems(items) {
  const ids = items
    .filter((i) => !i.acked && i.status === "done" && !ackSent.has(i.id))
    .map((i) => i.id);
  if (!ids.length) return;
  ids.forEach((id) => ackSent.add(id));
  api("/api/chat/ack", { method: "POST", body: JSON.stringify({ ids }) })
    .catch(() => ids.forEach((id) => ackSent.delete(id)));
}

const WEEKDAYS_KO = ["일", "월", "화", "수", "목", "금", "토"];

function fmtDayKey(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function fmtShortTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function dateDivider(iso) {
  const d = new Date(iso);
  const el = document.createElement("div");
  el.className = "date-divider";
  const span = document.createElement("span");
  span.textContent = `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAYS_KO[d.getDay()]})`;
  el.appendChild(span);
  return el;
}

function buildTimeLabel(source, item, pending) {
  const createdShort = fmtShortTime(item.created_at);
  const repliedShort = fmtShortTime(item.replied_at);
  if (source === "web") {
    return {
      text: createdShort ? `보냄 ${createdShort}` : "",
      title: item.created_at ? `보낸 시각: ${fmtTime(item.created_at)}` : "",
    };
  }
  if (pending) {
    return {
      text: createdShort ? `시작 ${createdShort}` : "",
      title: item.created_at ? `작업 시작(요청) 시각: ${fmtTime(item.created_at)}` : "",
    };
  }
  if (createdShort && repliedShort && createdShort !== repliedShort) {
    return {
      text: `시작 ${createdShort} → 완료 ${repliedShort}`,
      title: `작업 시작: ${fmtTime(item.created_at)} / 완료: ${fmtTime(item.replied_at)}`,
    };
  }
  const doneIso = item.replied_at || item.created_at;
  const doneShort = repliedShort || createdShort;
  return {
    text: doneShort,
    title: doneIso ? `시각: ${fmtTime(doneIso)}` : "",
  };
}

function quoteBlock(item) {
  const quote = item.reply_quote ||
    (item.reply_to ? (() => {
      const original = itemsById.get(item.reply_to);
      if (!original) return null;
      const text = original.source === "web" ? original.message
        : (original.reply || "");
      return { name: NAMES[original.source], text: snippet(text, 120) };
    })() : null);
  if (!quote) return null;
  const el = document.createElement("div");
  el.className = "reply-quote";
  const who = document.createElement("strong");
  who.textContent = `↩ ${quote.name}에게 답글`;
  const body = document.createElement("span");
  body.textContent = quote.text;
  el.append(who, body);
  return el;
}

function replyButton(item, name, text) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "reply-btn";
  btn.textContent = "↩ 답글";
  btn.addEventListener("click", () => setReplyTarget(item.id, name, text));
  return btn;
}

function setReplyTarget(id, name, text) {
  replyTarget = { id, name, text: snippet(text, 80) };
  $("#reply-bar-text").textContent = `↩ ${name}: ${replyTarget.text}`;
  $("#reply-bar").hidden = false;
  $("#input").focus();
}

function clearReplyTarget() {
  replyTarget = null;
  $("#reply-bar").hidden = true;
  $("#reply-bar-text").textContent = "";
}

$("#reply-cancel").addEventListener("click", clearReplyTarget);

function bubble(source, text, item, pending = false) {
  const wrap = document.createElement("div");
  wrap.className = `msg ${source}`;
  const inner = document.createElement("div");
  const meta = document.createElement("div");
  meta.className = "meta";
  const nameEl = document.createElement("span");
  nameEl.className = "agent-name";
  if (source !== "web") {
    nameEl.appendChild(createAgentBadge(source, "agent-badge-sm"));
  }
  const labelSpan = document.createElement("span");
  labelSpan.textContent = NAMES[source] || source;
  nameEl.appendChild(labelSpan);
  meta.appendChild(nameEl);
  const timeInfo = buildTimeLabel(source, item, pending);
  if (timeInfo.text) {
    const tEl = document.createElement("time");
    tEl.className = "msg-time";
    tEl.textContent = timeInfo.text;
    if (timeInfo.title) tEl.title = timeInfo.title;
    meta.appendChild(tEl);
  }
  if (!pending) meta.appendChild(replyButton(item, NAMES[source], text));
  const body = document.createElement("div");
  body.className = "bubble" + (pending ? " pending" : "");
  const quote = quoteBlock(item);
  if (quote) body.appendChild(quote);
  const itemArtifacts = extractWorkspaceArtifacts([item]).filter((a) => a.content != null);
  const cleanedText = itemArtifacts.length ? stripVisualBlocks(text) : text;
  const textEl = document.createElement("span");
  // 첨부만 보낸 메시지의 자리표시 문구는 숨긴다
  const showText = !(cleanedText === "(첨부 파일)" && (item.attachments || []).length);
  if (showText && cleanedText) {
    textEl.innerHTML = formatRichText(cleanedText);
    body.appendChild(textEl);
  } else if (!cleanedText && itemArtifacts.length) {
    const note = document.createElement("span");
    note.className = "visual-only-note";
    note.textContent = "시각화 결과물을 생성했습니다. 오른쪽 패널에서 확인하세요.";
    body.appendChild(note);
  }
  if (itemArtifacts.length) {
    const row = document.createElement("div");
    row.className = "inline-files-row";
    for (const art of itemArtifacts) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "inline-file-pill";
      btn.textContent = `미리보기 · ${art.name}`;
      btn.addEventListener("click", () => openWorkspaceArtifact(art.id));
      row.appendChild(btn);
    }
    body.appendChild(row);
  }
  if (!pending && approvals && (item?.approval || approvalViews.has(item?.id))) {
    const view = approvalViews.get(item.id);
    const row = document.createElement("div");
    row.className = "approval-action-row";
    if (view?.kind === "waiting") {
      row.append(...approvalButtons(view.approval));
    } else {
      row.classList.add("approval-done");
      row.textContent = !view ? "답을 기다리지 않는 요청이에요"
        : view.kind === "busy" ? APPROVAL_BUSY_TEXT : `${view.label} 처리 중…`;
    }
    body.appendChild(row);
  }
  const attached = attachmentBlock(item);
  if (attached) body.appendChild(attached);
  inner.append(meta, body);
  wrap.appendChild(inner);
  return wrap;
}

function passBadge(source, item) {
  const wrap = document.createElement("div");
  wrap.className = "pass-line";
  const t = fmtShortTime(item?.replied_at || item?.created_at);
  wrap.textContent = t ? `${NAMES[source]} 패스 · ${t}` : `${NAMES[source]} 패스`;
  return wrap;
}

// 한글 뒤에는 \b(단어 경계)가 생기지 않아 "@뮤즈 " 같은 한글 멘션이 강조되지 않던 문제를
// 영문·숫자가 뒤따르지 않을 때만 끊는 방식으로 바꿨다.
function highlightMentions(text) {
  const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return esc.replace(/@(전체|모두|all|뮤즈|피클|록비서|클릭|붓짱|버드|제미나이|클로드|챗지피티|안티그래비티|안티|muse|pickle|rok|click|butjjang|bird|gemini|claude|gpt|chatgpt|antigravity)(?![A-Za-z0-9_])/gi,
    '<mark class="mention">@$1</mark>');
}
