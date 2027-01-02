"use strict";

// 비서 배지, 서식·수식·코드 카드.

// ------------------------------------------------------------------ 공식 에이전트 원형 배지 · 테마 · 브리핑/안건 시트

const AGENT_LOGO_SRC = {
  muse: "logo-muse-jolly.png?v=3",
  gemini: "logo-gemini.svg?v=1",
  claude: "logo-claude.svg?v=1",
  antigravity: "logo-antigravity.svg?v=1",
  gpt: "logo-gpt.svg?v=1",
};

function createAgentBadge(source, sizeClass = "agent-badge-sm") {
  const wrap = document.createElement("span");
  const logo = AGENT_LOGO_SRC[source];
  if (logo) {
    wrap.className = `agent-badge ${sizeClass} badge-${source}`;
    const img = document.createElement("img");
    img.src = logo;
    img.alt = NAMES[source] || source;
    wrap.appendChild(img);
  } else {
    wrap.className = `agent-badge ${sizeClass} badge-fallback`;
    wrap.textContent = (NAMES[source] || source || "?").slice(0, 1);
  }
  return wrap;
}

function stripVisualBlocks(text) {
  if (!text) return "";
  if (!text.includes("```")) return text.trim();
  return parseCodeFences(text).strippedText;
}

function escapeHtmlAttr(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function renderMathHTML(tex, displayMode) {
  const clean = String(tex || "").trim();
  if (!clean) return "";
  if (window.katex && typeof window.katex.renderToString === "function") {
    try {
      const rendered = window.katex.renderToString(clean, {
        displayMode: !!displayMode,
        throwOnError: false,
        strict: false,
      });
      return displayMode
        ? `<div class="math-block">${rendered}</div>`
        : `<span class="math-inline">${rendered}</span>`;
    } catch {}
  }
  const escaped = escapeHtmlAttr(clean);
  return displayMode
    ? `<div class="math-block math-pending math-fallback" data-display="1" data-latex="${escaped}">${escaped}</div>`
    : `<span class="math-inline math-pending math-fallback" data-display="0" data-latex="${escaped}">${escaped}</span>`;
}

window.hydratePendingMath = function hydratePendingMath() {
  if (!window.katex || typeof window.katex.renderToString !== "function") return;
  document.querySelectorAll(".math-pending[data-latex]").forEach((el) => {
    const tex = el.getAttribute("data-latex") || "";
    const displayMode = el.getAttribute("data-display") === "1";
    try {
      el.innerHTML = window.katex.renderToString(tex, {
        displayMode,
        throwOnError: false,
        strict: false,
      });
      el.classList.remove("math-pending", "math-fallback");
    } catch {}
  });
};

const CURRENCY_ONLY_RE = /^\s*\d[\d,.\s]*(?:[kKmMbB]|원|달러|USD|KRW)?\s*$/;

function escapeHtmlText(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function highlightCodeSyntax(code, lang) {
  const norm = String(lang || "").toLowerCase();
  const isShell = ["bash", "sh", "zsh", "shell", "console", "terminal"].includes(norm);
  const esc = escapeHtmlText(code);
  if (!isShell) {
    // Lightweight safe highlighting for strings, comments, and common keywords
    return esc.replace(
      /(#[^\n]*|\/\/[^\n]*|"(?:\\.|[^"\n])*"|'(?:\\.|[^'\n])*'|\b(?:def|class|return|import|from|const|let|var|function|async|await|if|else|for|while|try|catch|true|false|null|None|func|struct|guard)\b)/g,
      (m) => {
        if (m.startsWith("#") || m.startsWith("//")) return `<span class="tok-cmt">${m}</span>`;
        if (m.startsWith('"') || m.startsWith("'")) return `<span class="tok-str">${m}</span>`;
        return `<span class="tok-kw">${m}</span>`;
      }
    );
  }
  // Shell command highlighting matching Antigravity / Claude Code card palette
  const tokenRe = /("(?:\\.|[^"])*"|'(?:[^']*)'|#[^\n]*|&&|\|\||\||\s--?[A-Za-z0-9][A-Za-z0-9_-]*|\b(?:git|bash|sh|zsh|ssh|scp|curl|open|python3|python|pip|pip3|npm|npx|node|brew|sudo|chmod|mkdir|cp|mv|rm|cat|echo|cd|ls|sed|grep|rg|awk|tar|ditto|xattr|systemctl|journalctl|gh|pytest|swiftc|docker)\b)/g;
  return esc.replace(tokenRe, (m) => {
    if (m.startsWith("#")) return `<span class="tok-cmt">${m}</span>`;
    if (m.startsWith('"') || m.startsWith("'")) return `<span class="tok-str">${m}</span>`;
    if (m === "&&" || m === "||" || m === "|") return `<span class="tok-op">${m}</span>`;
    if (/^\s-/.test(m)) return m[0] + `<span class="tok-flag">${m.slice(1)}</span>`;
    return `<span class="tok-cmd">${m}</span>`;
  });
}

function renderCodeCardHTML(lang, rawCode) {
  const cleanCode = String(rawCode || "").replace(/^\n+|\n+$/g, "");
  const label = (lang || "code").toLowerCase();
  const highlighted = highlightCodeSyntax(cleanCode, label);
  const encoded = escapeHtmlAttr(cleanCode);
  return (
    `<div class="code-card" data-lang="${escapeHtmlAttr(label)}">` +
      `<div class="code-card-head">` +
        `<span class="code-card-lang">${escapeHtmlText(label)}</span>` +
        `<button type="button" class="code-copy-btn" data-copy-code="${encoded}" aria-label="코드 복사" title="클립보드에 복사">` +
          `<svg class="copy-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2.5"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>` +
          `<span class="copy-lbl">복사</span>` +
        `</button>` +
      `</div>` +
      `<pre class="code-card-pre"><code>${highlighted}</code></pre>` +
    `</div>`
  );
}

function formatRichText(text) {
  const placeholders = [];
  const stash = (html) => {
    const idx = placeholders.length;
    placeholders.push(html);
    return `\u0000TOK${idx}\u0000`;
  };

  let src = String(text || "").replace(/\r\n/g, "\n");
  // 0. Extract fenced code blocks first -> Antigravity/Claude-Code style copyable cards
  src = src.replace(/(^|\n)```([A-Za-z0-9_+#.-]*)(?:[ \t]+[^\n]*)?\n([\s\S]*?)\n```(?=[ \t]*(?:\n|$))/g, (_, lead, lang, code) => {
    return `${lead}${stash(renderCodeCardHTML(lang, code))}`;
  });
  // 1. Protect inline code first so $vars inside code are never treated as LaTeX
  src = src.replace(/`([^`\n]+)`/g, (_, code) => {
    const esc = code.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return stash(`<code class="inline-code">${esc}</code>`);
  });

  // 2. Extract display math blocks: $$...$$ or \[...\]
  src = src.replace(/\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g, (_, a, b) => {
    return stash(renderMathHTML(a ?? b, true));
  });

  // 3. Extract inline math: \(...\) and $...$ (ignoring plain currency)
  src = src.replace(/\\\(([^\n]+?)\\\)/g, (_, inner) => stash(renderMathHTML(inner, false)));
  src = src.replace(/(?<![\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g, (whole, inner) => {
    if (CURRENCY_ONLY_RE.test(inner)) return whole;
    return stash(renderMathHTML(inner, false));
  });

  const formatInline = (cellText) => {
    let h = highlightMentions(cellText.trim());
    h = h.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    return h;
  };

  // 3.5. Extract GFM Markdown tables -> semantic responsive <table>
  const splitRow = (line) => {
    let trimmed = line.trim();
    if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
    if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
    return trimmed.split("|").map((c) => c.trim());
  };
  const isSepRow = (line) => {
    if (!line || !line.includes("-")) return false;
    const cells = splitRow(line);
    return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
  };
  const parseAlign = (cell) => {
    const t = cell.trim();
    if (t.startsWith(":") && t.endsWith(":")) return "center";
    if (t.endsWith(":")) return "right";
    return "left";
  };

  const rawLines = src.split("\n");
  const outLines = [];
  for (let i = 0; i < rawLines.length; i++) {
    if (
      i + 1 < rawLines.length &&
      rawLines[i].includes("|") &&
      isSepRow(rawLines[i + 1])
    ) {
      const headers = splitRow(rawLines[i]);
      const sepCells = splitRow(rawLines[i + 1]);
      if (headers.length >= 2 && sepCells.length >= 2) {
        const colCount = Math.max(headers.length, sepCells.length);
        const aligns = Array.from({ length: colCount }, (_, idx) => parseAlign(sepCells[idx] || "---"));
        const bodyRows = [];
        let j = i + 2;
        while (j < rawLines.length && rawLines[j].includes("|") && rawLines[j].trim() !== "") {
          if (rawLines[j].includes("\u0000TOK") && !rawLines[j].replace(/\u0000TOK\d+\u0000/g, "").includes("|")) {
            break;
          }
          bodyRows.push(splitRow(rawLines[j]));
          j++;
        }
        if (bodyRows.length > 0) {
          const ths = Array.from({ length: colCount }, (_, idx) => {
            const al = aligns[idx] !== "left" ? ` style="text-align:${aligns[idx]}"` : "";
            return `<th${al}>${formatInline(headers[idx] || "")}</th>`;
          }).join("");
          const trs = bodyRows.map((row) => {
            const tds = Array.from({ length: colCount }, (_, idx) => {
              const al = aligns[idx] !== "left" ? ` style="text-align:${aligns[idx]}"` : "";
              return `<td${al}>${formatInline(row[idx] || "")}</td>`;
            }).join("");
            return `<tr>${tds}</tr>`;
          }).join("");
          outLines.push(
            stash(
              `<div class="md-table-wrap" tabindex="0" role="region" aria-label="표">` +
              `<table class="md-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>` +
              `</div>`
            )
          );
          i = j - 1;
          continue;
        }
      }
    }
    outLines.push(rawLines[i]);
  }
  src = outLines.join("\n");

  // 4. Escape prose, highlight @mentions and **bold**
  let html = highlightMentions(src);
  html = html.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");

  // 5. Restore stashed inline code, tables, and rendered math (nested tokens supported)
  for (let pass = 0; pass < 3 && /\u0000TOK\d+\u0000/.test(html); pass++) {
    html = html.replace(/\u0000TOK(\d+)\u0000/g, (_, idx) => placeholders[Number(idx)] ?? "");
  }
  return html;
}

function openWorkspaceArtifact(id) {
  dismissedArtifactIds.delete(id);
  selectedArtifactId = id;
  setWorkspaceTab("files");
  workspaceOpen = true;
  if (!isDesktopViewport()) sessionsOpen = false;
  syncPaneVisibility();
  lastRenderedArtifactsKey = "";
  lastRenderedPreviewKey = "";
  renderWorkspace(lastItems);
}
