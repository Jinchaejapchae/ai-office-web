"use strict";

// 여러 파일이 함께 쓰는 상태와 서버 요청.

const CONFIG = window.AI_OFFICE_CONFIG;
const NAMES = { web: "대표님", muse: "뮤즈", pickle: "피클", rok: "록비서", click: "클릭", butjjang: "붓짱", bird: "버드", gemini: "Gemini", claude: "Claude", gpt: "ChatGPT", antigravity: "Antigravity" };
const AVATARS = { web: "👑", muse: "🟣", pickle: "🟢", rok: "🔵", click: "🟠", butjjang: "🌸", bird: "🐦", gemini: "🔷", claude: "🧡", gpt: "🤖", antigravity: "🚀" };

let sessionToken = sessionStorage.getItem("ai-office-session") || "";
let mode = "meeting";           // "meeting" | "one-on-one"
let oneOnOneTarget = null;
let meetingTurns = 20;
let discussionMode = sessionStorage.getItem("ai-office-discuss") || "free"; // "free" | "round"
let activeMeetingId = null;
let pollTimer = null;
let feedInFlight = null;        // 진행 중인 피드 요청 (겹쳐 보내지 않기)
let feedQueued = false;         // 요청 중에 새로고침이 또 필요해졌는지
let pollFailures = 0;           // 연속 실패 횟수 (재시도 간격 늘리기)
let lastFeedSig = "";           // 직전 피드 내용 — 같으면 다시 그리지 않음
let feedPinned = true;          // 사용자가 대화창 맨 아래를 보고 있는지
const feedNodes = new Map();    // 항목 키 → {sig, node} (바뀐 말풍선만 새로 그림)
const ackSent = new Set();      // 이미 읽음 처리 요청을 보낸 항목
let sending = false;            // 전송 중 (중복 전송 막기)
let uploadsInFlight = 0;        // 업로드 중인 첨부 수
let lastItems = [];             // 대화 저장용 최근 피드
let replyTarget = null;         // {id, name, text} 답글 대상 말풍선
let selectedAgendaId = null;    // 회의 시작 시 연동할 안건
let lastAgendas = [];
let pendingAttachments = [];    // 업로드 완료, 전송 대기 중인 첨부 메타데이터
let conclusionExpanded = sessionStorage.getItem("ai-office-conclusion-expanded") === "1";
let currentSessionId = localStorage.getItem("ai-office-session-id") || "default";
let sessionsList = [];
let workspaceTab = "files"; // "files" | "board"
let selectedArtifactId = null;
const dismissedArtifactIds = new Set();
const serverDeletedArtifactIds = new Set();
let wsFileListFilter = "all";
const selectedFileIds = new Set();
let lastVisibleFileRows = [];
let bulkDeletingFiles = false;
let lastRenderedArtifactsKey = "";
let lastRenderedPreviewKey = "";

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const API_TIMEOUT_MS = 30000;   // Render 무료 서버가 깨어나는 시간까지 고려

async function api(path, options = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), options.timeout || API_TIMEOUT_MS);
  const token = sessionToken;
  let resp;
  try {
    resp = await fetch(CONFIG.RELAY_URL + path, {
      ...options,
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...(options.headers || {}),
      },
    });
  } catch (err) {
    throw new Error(err.name === "AbortError" ? "서버 응답이 늦어요" : "네트워크 연결을 확인해 주세요");
  } finally {
    clearTimeout(timer);
  }
  if (resp.status === 401) {
    sessionExpired(token);
    throw new Error("세션 만료");
  }
  if (!resp.ok) {
    const data = await resp.json().catch(() => ({}));
    throw Object.assign(new Error((typeof data.detail === "string" && data.detail) || `요청 실패 (${resp.status})`), { status: resp.status });
  }
  return resp.json();
}
