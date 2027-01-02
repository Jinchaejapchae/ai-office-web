"use strict";

// 비서 로그인과 연결 명령.

// ------------------------------------------------------------------ 비서 로그인 · 연결 설정 (사용자 선택형)
const API_PROVIDERS = {
  openai: { label: "OpenAI", base_url: "https://api.openai.com/v1", model: "gpt-5.4-mini" },
  gemini: { label: "Google Gemini API", base_url: "", model: "gemini-3.5-flash-lite" },
  xai: { label: "xAI Grok", base_url: "https://api.x.ai/v1", model: "grok-4-fast" },
  perplexity: { label: "Perplexity", base_url: "https://api.perplexity.ai", model: "sonar-pro" },
  openrouter: { label: "OpenRouter", base_url: "https://openrouter.ai/api/v1", model: "openrouter/auto" },
};

function defaultConnectMethodFor(agentId) {
  if (agentId === "muse") return "relay";
  if (agentId === "gemini") return "api";
  if (agentId === "claude" || agentId === "antigravity" || agentId === "gpt") return "cli";
  return "api";
}

function defaultProviderFor(agentId) {
  if (agentId === "gemini") return "gemini";
  if (agentId === "gpt") return "openai";
  if (agentId === "pickle") return "xai";
  if (agentId === "rok") return "perplexity";
  return "openrouter";
}

function applyDefaultConnectMethod(agentId) {
  const defMethod = defaultConnectMethodFor(agentId);
  const radio = $(`input[name="connect-method"][value="${defMethod}"]`);
  if (radio) radio.checked = true;
  const provSel = $("#connect-provider-select");
  if (provSel) provSel.value = defaultProviderFor(agentId);
}

function buildConnectSnippet(agentId, method, providerKey) {
  const name = NAMES[agentId] || agentId;
  const relay = (CONFIG.RELAY_URL || location.origin).replace(/\/$/, "");

  if (method === "cli") {
    if (agentId === "gpt") {
      return {
        cmd: "command -v codex >/dev/null 2>&1 || npm install -g @openai/codex; codex login --device-auth && sudo systemctl restart ai-office-poller",
        hint: "ChatGPT 구독 계정으로 로그인합니다 (미설치 시 자동 설치, 맥북은 codex login).",
      };
    }
    if (agentId === "claude") {
      return {
        cmd: "export PATH=\"$HOME/.local/bin:$PATH\"; command -v claude >/dev/null 2>&1 || curl -fsSL https://claude.ai/install.sh | bash; export PATH=\"$HOME/.local/bin:$PATH\"; claude auth login",
        hint: "Claude Pro/Max 구독 계정 로그인 (claude CLI 미설치 시 자동으로 먼저 설치합니다).",
      };
    }
    if (agentId === "antigravity") {
      return {
        cmd: "export PATH=\"$HOME/.local/bin:$HOME/.antigravity/antigravity/bin:$PATH\"; command -v agy >/dev/null 2>&1 || curl -fsSL https://antigravity.google/cli/install.sh | bash; export PATH=\"$HOME/.local/bin:$HOME/.antigravity/antigravity/bin:$PATH\"; agy login",
        hint: "Google Antigravity 계정 로그인 (agy CLI 미설치 시 자동으로 먼저 설치, 오라클 SSH는 agy login --no-browser).",
      };
    }
    if (agentId === "gemini") {
      return {
        cmd: "umask 077 && read -rs -p 'Gemini API Key: ' K && printf '%s\\n' \"$K\" > ~/.config/ai-office/gemini_api_key && unset K && sudo systemctl restart ai-office-poller",
        hint: "개인 계정은 Gemini CLI 구글 로그인이 종료되어 Gemini API 키 방식을 권장합니다.",
      };
    }
    return {
      cmd: `python3 ~/ai-office-tools/auto_responder.py --check`,
      hint: `${name}은 전용 CLI가 없어 'API 키 연결' 또는 '릴레이 봇' 방식을 선택해 연결하세요.`,
    };
  }

  if (method === "api") {
    const prov = API_PROVIDERS[providerKey] || API_PROVIDERS.openai;
    if (agentId === "gemini" || providerKey === "gemini") {
      if (agentId === "gemini") {
        return {
          cmd: "umask 077 && read -rs -p 'Gemini API Key: ' K && printf '%s\\n' \"$K\" > ~/.config/ai-office/gemini_api_key && unset K && sudo systemctl restart ai-office-poller",
          hint: "키가 화면에 보이지 않고 chmod 600 파일에만 안전 저장됩니다.",
        };
      }
    }
    if (agentId === "gpt" && providerKey === "openai") {
      return {
        cmd: "umask 077 && read -rs -p 'OpenAI API Key: ' K && printf '%s\\n' \"$K\" > ~/.config/ai-office/openai_api_key && unset K && sudo systemctl restart ai-office-poller",
        hint: "OpenAI API 키를 ~/.config/ai-office/openai_api_key (chmod 600)에 저장합니다.",
      };
    }
    const modeVal = providerKey === "gemini" ? "gemini_api" : "openai_compat";
    const cmd = `python3 -c 'import getpass,json,os,pathlib; p=pathlib.Path.home()/".config/ai-office/agent_profiles.json"; p.parent.mkdir(parents=True,exist_ok=True); d=json.loads(p.read_text()) if p.exists() else {}; k=getpass.getpass("${prov.label} API Key: ").strip(); d["${agentId}"]={"mode":"${modeVal}","provider_label":"${prov.label}","base_url":"${prov.base_url}","model":"${prov.model}","api_key":k}; p.write_text(json.dumps(d,ensure_ascii=False,indent=2)); os.chmod(p,0o600); print("저장 완료")' && sudo systemctl restart ai-office-poller`;
    return {
      cmd,
      hint: `${name}에 ${prov.label}(${prov.model}) API 키를 숨김 입력으로 저장하고 폴러를 재시작합니다.`,
    };
  }

  // method === "relay"
  return {
    cmd: `너는 AI 비서실의 '${name}(source: ${agentId})'이야.\n- 릴레이 주소: ${relay}\n- 공통 헤더: X-API-Key: <비서실 공유 키 입력>\n- 호출 확인: GET /api/chat/signal?source=${agentId} -> has_pending이면 GET /api/chat/pending?source=${agentId}\n- 답장: POST /api/chat/reply {"id": "<id>", "reply": "<답변>"}\n- 패스: POST /api/chat/reply {"id": "<id>", "pass": true}\n- 새 발언: POST /api/chat/agent-message {"source": "${agentId}", "message": "..."}`,
    hint: `외부 AI(뮤즈·커스텀 GPT·봇) 채팅창에 복사해 넣고 <비서실 공유 키>만 채워 전송하세요.`,
  };
}

function renderAgentConnectPanel() {
  const sel = $("#connect-agent-select");
  const cmdBox = $("#connect-cmd-box");
  const hintEl = $("#connect-hint");
  const statusEl = $("#connect-agent-status");
  const provRow = $("#connect-provider-row");
  const provSel = $("#connect-provider-select");
  if (!sel || !cmdBox) return;

  const agentId = sel.value || "gpt";
  const checkedMethod = $('input[name="connect-method"]:checked');
  const method = checkedMethod ? checkedMethod.value : "cli";
  if (provRow) provRow.hidden = (method !== "api");

  const { label, cls } = agentStatusSummary(agentId, lastStatusData);
  if (statusEl) {
    statusEl.className = `agent-status-chip ${cls}`;
    statusEl.textContent = `${NAMES[agentId] || agentId} · ${label}`;
  }

  const snippet = buildConnectSnippet(agentId, method, provSel ? provSel.value : "openai");
  cmdBox.textContent = snippet.cmd;
  if (hintEl) hintEl.textContent = snippet.hint;
}

$("#connect-agent-select")?.addEventListener("change", (ev) => {
  applyDefaultConnectMethod(ev.target.value);
  renderAgentConnectPanel();
});
$$('input[name="connect-method"]').forEach((el) =>
  el.addEventListener("change", renderAgentConnectPanel));
$("#connect-provider-select")?.addEventListener("change", renderAgentConnectPanel);
$("#connect-copy-btn")?.addEventListener("click", async () => {
  const txt = $("#connect-cmd-box")?.textContent || "";
  if (!txt) return;
  try {
    await navigator.clipboard.writeText(txt);
    setStatus("연결 명령 · 지침을 클립보드에 복사했어요!");
  } catch {
    setStatus("복사에 실패했어요. 위 상자를 직접 선택해 복사해 주세요.");
  }
});

applyDefaultConnectMethod($("#connect-agent-select")?.value || "gpt");
renderAgentConnectPanel();
updateSettingsBadge();
