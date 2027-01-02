"use strict";

// 보내기와 @ 부르기 메뉴.

// ------------------------------------------------------------------ 전송

$("#composer").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (sending) return;
  if (uploadsInFlight > 0) { setStatus("첨부 업로드가 끝나면 보낼 수 있어요."); return; }
  const input = $("#input");
  const rawMessage = input.value.trim();
  if (!rawMessage && !pendingAttachments.length) return;
  const message = typeof formatOutgoingCodingMessage === "function"
    ? formatOutgoingCodingMessage(rawMessage)
    : rawMessage;
  if (lastStatusData) {
    const lowerMsg = message.toLowerCase();
    const mentionedAgents = MENTION_ITEMS
      .filter((it) => it.id !== "all" && it.kw.some((k) => lowerMsg.includes(`@${k}`)))
      .map((it) => it.id);
    if (mentionedAgents.length > 0 && !mentionedAgents.some((id) => isAgentConnected(id, lastStatusData))) {
      promptAgentConnectRequest(mentionedAgents[0]);
      return;
    }
  }

  let payload;
  if (mode === "one-on-one") {
    payload = { message, participants: [oneOnOneTarget], meeting_turns: 1,
                target: oneOnOneTarget, agenda_id: selectedAgendaId };
  } else {
    const participants = selectedParticipants();
    if (!participants.length) { setStatus("참가 비서를 한 명 이상 선택하세요."); return; }
    payload = { message, participants, mode: discussionMode,
                meeting_turns: meetingTurns, target: null,
                mention_only: true,
                meeting_id: activeMeetingId,
                // 진행 중 회의 개입에는 안건을 새로 붙이지 않는다
                agenda_id: activeMeetingId ? null : selectedAgendaId };
  }
  payload.session_id = currentSessionId;
  if (replyTarget) payload.reply_to = replyTarget.id;
  if (pendingAttachments.length) {
    payload.attachments = pendingAttachments.map((m) => m.id);
  }

  input.value = "";
  input.style.height = "";
  const sendBtn = $("#send-btn");
  if (sendBtn && !prefersReducedMotion()) {
    sendBtn.classList.remove("is-launching");
    void sendBtn.offsetWidth;
    sendBtn.classList.add("is-launching");
    setTimeout(() => sendBtn.classList.remove("is-launching"), 360);
  }
  showOptimisticBubble(message || (pendingAttachments.length ? "(첨부 파일)" : ""));
  sending = true;
  updateSendState();
  paintActivityStatusLine();
  try {
    await api("/api/chat/send", { method: "POST", body: JSON.stringify(payload) });
    clearReplyTarget();
    pendingAttachments = [];
    renderAttachBar();
    if (payload.agenda_id) selectedAgendaId = null;
    feedPinned = true;  // 내가 보낸 말은 바로 보이게
    await refreshFeed();
  } catch (err) {
    clearOptimisticBubble();
    // 전송 중에 새로 입력한 글이 있으면 덮어쓰지 않는다
    if (!input.value) input.value = message;
    setStatus(err.message);
  } finally {
    sending = false;
    updateSendState();
    paintActivityStatusLine();
  }
});

// @ 멘션 자동완성 (방향키 이동, Enter/Tab 선택, Esc 닫기)
const MENTION_ITEMS = [
  { id: "all", label: "전체", sub: "뮤즈·Gemini·Claude·Antigravity", insert: "@전체 ", kw: ["전체", "모두", "all"] },
  { id: "muse", label: "뮤즈", sub: "기본", insert: "@뮤즈 ", kw: ["뮤즈", "졸리", "muse"] },
  { id: "gemini", label: "Gemini", sub: "기본", insert: "@Gemini ", kw: ["gemini", "제미나이"] },
  { id: "claude", label: "Claude", sub: "기본", insert: "@Claude ", kw: ["claude", "클로드", "자비스"] },
  { id: "antigravity", label: "Antigravity", sub: "기본", insert: "@Antigravity ", kw: ["antigravity", "안티그래비티", "안티"] },
  { id: "pickle", label: "피클", sub: "추가", insert: "@피클 ", kw: ["피클", "pickle"] },
  { id: "rok", label: "록비서", sub: "추가", insert: "@록비서 ", kw: ["록비서", "rok"] },
  { id: "click", label: "클릭", sub: "추가", insert: "@클릭 ", kw: ["클릭", "click"] },
  { id: "butjjang", label: "붓짱", sub: "추가", insert: "@붓짱 ", kw: ["붓짱", "butjjang"] },
  { id: "bird", label: "버드", sub: "추가", insert: "@버드 ", kw: ["버드", "bird"] },
  { id: "gpt", label: "ChatGPT", sub: "추가", insert: "@ChatGPT ", kw: ["chatgpt", "gpt", "챗지피티", "지피티", "openai"] },
];
let mentionMatches = [];
let mentionIdx = 0;
let mentionRange = null;

function closeMentionMenu() {
  mentionMatches = [];
  mentionRange = null;
  const menu = $("#mention-menu");
  if (menu) { menu.hidden = true; menu.innerHTML = ""; }
}

function connectedMentionAgentIds() {
  const connected = new Set();
  for (const it of MENTION_ITEMS) {
    if (it.id === "all") continue;
    if (isAgentConnected(it.id, lastStatusData)) connected.add(it.id);
  }
  return connected;
}

function applyMentionItem(item) {
  const input = $("#input");
  if (!input || !mentionRange) return;
  const connected = connectedMentionAgentIds();
  const isConn = item.id === "all" ? connected.size > 0 : connected.has(item.id);
  if (!isConn) {
    const val = input.value;
    input.value = val.slice(0, mentionRange.start) + val.slice(mentionRange.end);
    input.setSelectionRange(mentionRange.start, mentionRange.start);
    closeMentionMenu();
    if (item.id === "all") {
      setStatus("🔌 현재 연결된 모델이 없습니다. 먼저 비서를 연결해 주세요!");
      openAgentConnect("gpt");
    } else {
      promptAgentConnectRequest(item.id);
    }
    return;
  }
  const val = input.value;
  input.value = val.slice(0, mentionRange.start) + item.insert + val.slice(mentionRange.end);
  const pos = mentionRange.start + item.insert.length;
  input.setSelectionRange(pos, pos);
  closeMentionMenu();
  input.focus();
}

function renderMentionMenu() {
  const menu = $("#mention-menu");
  if (!menu) return;
  const connected = connectedMentionAgentIds();
  if (!mentionMatches.length) {
    if (mentionRange && connected.size === 0) {
      menu.innerHTML = "";
      const emptyBtn = document.createElement("button");
      emptyBtn.type = "button";
      emptyBtn.className = "mention-empty-connect";
      emptyBtn.textContent = "🔌 현재 연결된 모델이 없습니다 · 눌러서 비서 연결하기";
      emptyBtn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        const input = $("#input");
        if (input && mentionRange) {
          input.value = input.value.slice(0, mentionRange.start) + input.value.slice(mentionRange.end);
        }
        closeMentionMenu();
        setStatus("🔌 먼저 비서를 연결해 주세요!");
        openAgentConnect("gpt");
      });
      menu.appendChild(emptyBtn);
      menu.hidden = false;
      return;
    }
    closeMentionMenu();
    return;
  }
  mentionIdx = ((mentionIdx % mentionMatches.length) + mentionMatches.length) % mentionMatches.length;
  menu.innerHTML = "";
  mentionMatches.forEach((item, idx) => {
    const isConn = item.id === "all" ? connected.size > 0 : connected.has(item.id);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "mention-opt" + (idx === mentionIdx ? " active" : "") + (isConn ? "" : " is-disconnected");
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", String(idx === mentionIdx));
    const dot = document.createElement("span");
    dot.className = "mention-dot " + (isConn ? "is-ok" : "is-off");
    dot.setAttribute("aria-hidden", "true");
    btn.appendChild(dot);
    const txt = document.createElement("span");
    txt.textContent = isConn ? `@${item.label}` : `@${item.label} (미연결 · 연결 요청)`;
    btn.appendChild(txt);
    btn.title = isConn ? item.sub : `${item.label} 미연결 — 선택 시 연결 설정을 엽니다`;
    btn.addEventListener("mousedown", (e) => { e.preventDefault(); applyMentionItem(item); });
    menu.appendChild(btn);
  });
  menu.hidden = false;
}

function updateMentionMenu() {
  const input = $("#input");
  const pos = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, pos);
  const m = before.match(/(?:^|\s)@([^\s@]*)$/);
  if (!m) { closeMentionMenu(); return; }
  const q = m[1].toLowerCase();
  const atPos = before.lastIndexOf("@");
  mentionRange = { start: atPos, end: pos };
  const connected = connectedMentionAgentIds();
  if (q) {
    mentionMatches = MENTION_ITEMS
      .filter((it) => it.kw.some((k) => k.includes(q)))
      .sort((a, b) => {
        const ac = a.id === "all" ? connected.size > 0 : connected.has(a.id);
        const bc = b.id === "all" ? connected.size > 0 : connected.has(b.id);
        return ac === bc ? 0 : (ac ? -1 : 1);
      });
  } else {
    const activeIds = new Set(visibleStatusAgents(lastStatusData));
    const connectedActive = MENTION_ITEMS.filter((it) => it.id !== "all" && activeIds.has(it.id) && connected.has(it.id));
    if (connectedActive.length > 0) {
      mentionMatches = [MENTION_ITEMS[0], ...connectedActive];
    } else {
      const anyConnected = MENTION_ITEMS.filter((it) => it.id !== "all" && connected.has(it.id));
      mentionMatches = anyConnected.length > 0 ? [MENTION_ITEMS[0], ...anyConnected] : [];
    }
  }
  mentionIdx = 0;
  renderMentionMenu();
}

$("#input").addEventListener("input", updateMentionMenu);

// Enter 전송 (멘션 메뉴 열림 시 방향키 이동·Enter/Tab 선택·Esc 닫기, 한글 조합 중 안전)
$("#input").addEventListener("keydown", (event) => {
  if (mentionMatches.length && !event.isComposing) {
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      event.preventDefault(); mentionIdx++; renderMentionMenu(); return;
    }
    if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      event.preventDefault(); mentionIdx--; renderMentionMenu(); return;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault(); applyMentionItem(mentionMatches[mentionIdx]); return;
    }
    if (event.key === "Escape") {
      event.preventDefault(); closeMentionMenu(); return;
    }
  }
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    closeMentionMenu();
    $("#composer").requestSubmit();
  }
});
