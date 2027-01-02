"use strict";

// 작업 승인 카드와 버튼.

// 승인을 기다리는 작업은 릴레이가 피드의 approvals로 알려 준다(작업을 들고 있는 비서가 답할 때마다 보고함).
// 대화 글을 읽고 짐작하지 않는다. 버튼은 작업 번호를 함께 보내고, 워커는 번호가 다른 답을 실행하지 않는다.
const APPROVAL_ACTIONS = {
  work: {
    title: "로컬 작업 승인", okLabel: "✓ 승인 · 바로 실행", okShort: "✓ 승인", okClass: "approval-btn-ok", okCmd: "승인",
    okToast: "로컬 작업을 승인해 바로 실행을 요청했습니다",
    noLabel: "거부", noCmd: "취소", noToast: "대기 중인 작업을 취소했습니다",
  },
  publish: {
    title: "PR 올리기", okLabel: "🚀 PR 올리기", okClass: "approval-btn-pr", okCmd: "올려",
    okToast: "변경 사항 커밋·푸시 및 PR 생성을 요청했습니다",
    noLabel: "로컬 유지", noCmd: "유지", noToast: "변경 사항을 로컬 브랜치에만 유지합니다",
  },
  merge: {
    title: "PR 머지", okLabel: "✓ PR 머지", okClass: "approval-btn-ok", okCmd: "머지",
    okToast: "PR 머지 및 로컬 main 동기화를 요청했습니다",
    noLabel: "나중에", noCmd: "유지", noToast: "PR은 열린 상태로 두겠습니다",
  },
};
const APPROVAL_SEND_GRACE_MS = 15000;
const APPROVAL_BUSY_TEXT = "이 비서가 답하는 중이에요. 끝나면 버튼이 나와요";
let approvals = null;            // 릴레이가 알려 준 목록. 이 세션의 피드를 받기 전에는 null
const approvalSent = new Map();  // 작업 번호 → 방금 누른 답 {label, at}

// 카드가 적힌 글 id → {approval, kind, label}. kind는 "waiting"(버튼 보임) · "sent"(누른 답을 처리하는 중) · "busy"(다른 말에 답하는 중).
function computeApprovalViews(now = Date.now()) {
  const list = (approvals || []).filter((a) => APPROVAL_ACTIONS[a.action]);
  for (const { id, busy } of list) {
    // 답이 끝났는데도 기다린다면 다시 누를 수 있어야 한다
    if (!busy && now - (approvalSent.get(id)?.at ?? now) >= APPROVAL_SEND_GRACE_MS) approvalSent.delete(id);
  }
  // 한 카드를 누르면 릴레이가 busy로 알려 주기 전에도 같은 비서의 다른 카드를 잠근다. 두 답이 합쳐지면 둘 다 놓친다.
  const answering = new Set(list.filter((a) => a.busy || approvalSent.has(a.id)).map((a) => a.source));
  return new Map(list.map((approval) => {
    const press = approvalSent.get(approval.id);
    const kind = press ? "sent" : answering.has(approval.source) ? "busy" : "waiting";
    return [approval.item_id, { approval, kind, label: press?.label || "" }];
  }));
}
let approvalViews = new Map();

function resetApprovalState() {
  approvals = null;
  approvalSent.clear();
}

function renderApprovals() {
  renderApprovalBar();
  syncFeedNodes($("#feed"), lastItems);
}

const approvalSendingIds = new Set();

async function answerApproval(approval, accept) {
  // 세션을 옮기는 사이 남아 있던 옛 버튼이 새 세션으로 승인을 보내지 않게 한다.
  if (approval.session_id !== currentSessionId) return;
  // 그사이 답했거나 더 새 요청이 온 카드는 보내지 않는다.
  const view = computeApprovalViews().get(approval.item_id);
  if (view?.kind !== "waiting" || view.approval.id !== approval.id) { renderApprovals(); return; }
  if (approvalSendingIds.has(approval.id)) return;
  const epoch = feedEpoch;
  approvalSendingIds.add(approval.id);
  syncApprovalButtons();
  const act = APPROVAL_ACTIONS[approval.action];
  const mention = approval.source === "antigravity" ? "@Antigravity" : "@Claude";
  const label = (accept ? act.okLabel : act.noLabel).replace(/^[^\p{L}\p{N}]+/u, "");
  try {
    const command = `${accept ? act.okCmd : act.noCmd} #${approval.id}`;
    const ok = await sendQuickBridgeAction(approval.source, command, `${mention} ${accept ? act.okToast : act.noToast}`);
    if (ok && epoch === feedEpoch) {
      approvalSent.set(approval.id, { label, at: Date.now() });
      setTimeout(() => { if (epoch === feedEpoch) renderApprovals(); }, APPROVAL_SEND_GRACE_MS + 100);
    }
  } finally {
    approvalSendingIds.delete(approval.id);
    if (epoch === feedEpoch) renderApprovals();
    syncApprovalButtons();
  }
}

function approvalButtons(approval, short = false) {
  const act = APPROVAL_ACTIONS[approval.action];
  const make = (cls, label, accept) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = cls;
    btn.textContent = label;
    btn.dataset.approvalId = approval.id;
    btn.disabled = approvalSendingIds.has(approval.id);
    btn.addEventListener("click", () => answerApproval(approval, accept));
    return btn;
  };
  return [make(act.okClass, (short && act.okShort) || act.okLabel, true), make("approval-btn-cancel", act.noLabel, false)];
}

function syncApprovalButtons() {
  document.querySelectorAll("[data-approval-id]").forEach((b) => { b.disabled = approvalSendingIds.has(b.dataset.approvalId); });
}

// 대화를 올려 보지 않아도 답할 수 있게, 기다리는 승인 요청을 입력창 위에 모아 둔다.
let approvalBarSig = "";
function renderApprovalBar() {
  const bar = $("#approval-bar");
  if (!bar) return;
  approvalViews = computeApprovalViews();
  const waiting = [...approvalViews.values()].filter((v) => v.kind !== "sent");
  const sig = JSON.stringify(waiting.map(({ approval, kind }) => [currentSessionId, approval.id, kind]));
  if (sig === approvalBarSig) return;
  approvalBarSig = sig;
  bar.textContent = "";
  for (const { approval, kind } of waiting) {
    const row = document.createElement("div");
    row.className = "approval-bar-row";
    const info = document.createElement("button");
    info.type = "button";
    info.className = "approval-bar-info";
    info.title = "요청 내용 보기";
    const title = document.createElement("strong");
    title.textContent = `${NAMES[approval.source] || approval.source} · ${APPROVAL_ACTIONS[approval.action].title}`;
    info.appendChild(title);
    const sub = document.createElement("span");
    sub.textContent = kind === "busy" ? `${approval.scope} · ${APPROVAL_BUSY_TEXT}` : approval.scope;
    info.appendChild(sub);
    info.addEventListener("click", async () => {
      const find = () => [...feedNodes].find(([k]) => k.startsWith("item:") && k.endsWith(`:${approval.item_id}`))?.[1].node;
      for (let i = 0; i < 8 && !find() && feedHasMore; i++) await loadOlderMessages();
      const node = find();
      if (!node) return;
      feedPinned = false;
      (node.querySelector(".approval-action-row") || node).scrollIntoView({ behavior: "smooth", block: "center" });
    });
    const acts = document.createElement("div");
    acts.className = "approval-bar-actions";
    if (kind === "waiting") acts.append(...approvalButtons(approval, true));
    row.append(info, acts);
    bar.appendChild(row);
  }
  bar.hidden = !waiting.length;
}
