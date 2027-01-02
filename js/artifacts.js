"use strict";

// 대화에서 시각화와 코드 뽑아내기.

const CODE_EXT_MAP = {
  html: "html", htm: "html", svg: "svg",
  python: "py", py: "py", javascript: "js", js: "js",
  typescript: "ts", ts: "ts", json: "json", css: "css",
  bash: "sh", sh: "sh", zsh: "sh", sql: "sql",
  swift: "swift", xml: "xml", yaml: "yaml", yml: "yaml",
};

const FENCE_OPEN_RE = /^\s*(`{3,})\s*([A-Za-z0-9_+.-]*)(?:[:\s]+([^\n`]+))?\s*$/;
const FENCE_CLOSE_RE = /^\s*(`{3,})\s*$/;

function isVisualFence(lang, body) {
  if (lang === "html" || lang === "htm" || lang === "svg" || lang === "mermaid") return true;
  const trimmed = (body || "").trim().toLowerCase();
  return !lang && (trimmed.startsWith("<!doctype html") || trimmed.startsWith("<html") || trimmed.startsWith("<svg"));
}

function repairTruncatedVisual(lang, body) {
  const lower = (body || "").toLowerCase();
  let out = body || "";
  if (lang === "html" || lang === "htm" || lower.includes("<!doctype html") || lower.includes("<html")) {
    if (lower.lastIndexOf("<script") > lower.lastIndexOf("</script")) out += "\n</script>";
    if (lower.lastIndexOf("<style") > lower.lastIndexOf("</style")) out += "\n</style>";
    if (!lower.includes("</body>")) out += "\n</body>";
    if (!lower.includes("</html>")) out += "\n</html>";
  } else if (lang === "svg" || lower.includes("<svg")) {
    if (!lower.includes("</svg>")) out += "\n</svg>";
  }
  return out;
}

function extractHtmlTitleFilename(html) {
  const m = String(html || "").match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m) return "";
  const cleaned = m[1].replace(/\s+/g, " ").replace(/[/\\:?*"<>|]+/g, " ").trim();
  if (!cleaned) return "";
  const short = cleaned.length > 40 ? cleaned.slice(0, 40).trim() : cleaned;
  return short.toLowerCase().endsWith(".html") ? short : `${short}.html`;
}

function parseCodeFences(text) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const fences = [];
  const kept = [];
  let inFence = false;
  let openTicks = 3;
  let openLang = "";
  let openName = "";
  let openHeader = "";
  let buf = [];

  for (const line of lines) {
    if (!inFence) {
      const m = line.match(FENCE_OPEN_RE);
      if (m) {
        inFence = true;
        openTicks = m[1].length;
        openLang = (m[2] || "").trim().toLowerCase();
        openName = (m[3] || "").trim();
        openHeader = line;
        buf = [];
        continue;
      }
      kept.push(line);
    } else {
      const mc = line.match(FENCE_CLOSE_RE);
      if (mc && mc[1].length >= openTicks) {
        const body = buf.join("\n").trim();
        const visual = isVisualFence(openLang, body);
        if (body) fences.push({ lang: openLang, name: openName, body, isVisual: visual });
        if (!visual) {
          kept.push(openHeader, ...buf, line);
        }
        inFence = false;
        openLang = "";
        openName = "";
        openHeader = "";
        buf = [];
      } else {
        buf.push(line);
      }
    }
  }

  // Recover truncated/unclosed trailing visual HTML/SVG/Mermaid fence
  if (inFence) {
    const rawBody = buf.join("\n").trim();
    if (rawBody && isVisualFence(openLang, rawBody)) {
      const repaired = repairTruncatedVisual(openLang, rawBody);
      fences.push({ lang: openLang, name: openName, body: repaired, isVisual: true });
    } else {
      kept.push(openHeader, ...buf);
    }
  }

  const strippedText = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { fences, strippedText };
}

const KATEX_AUTO_SNIPPET = [
  '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.18.2/dist/katex.min.css" integrity="sha256-fckbkmCNtfNSPP2lIN82MHsrOJ4XJdcazm5O+N7gZsc=" crossorigin="anonymous">',
  '<script defer src="https://cdn.jsdelivr.net/npm/katex@0.18.2/dist/katex.min.js" integrity="sha256-kDVNtgKTbYE9qt2jkaQ3bQcfXRJB2M/d8JHfTC44cw0=" crossorigin="anonymous"><\/script>',
  '<script defer src="https://cdn.jsdelivr.net/npm/katex@0.18.2/dist/contrib/auto-render.min.js" integrity="sha256-5TctGZvNrotN5x0PfOunKkuhJ3SifGCm8fd9A7MijuQ=" crossorigin="anonymous" onload="if(window.renderMathInElement){renderMathInElement(document.body,{delimiters:[{left:\'$$\',right:\'$$\',display:true},{left:\'\\\\[\',right:\'\\\\]\',display:true},{left:\'\\\\(\',right:\'\\\\)\',display:false},{left:\'$\',right:\'$\',display:false}],ignoredTags:[\'script\',\'noscript\',\'style\',\'textarea\',\'pre\',\'code\'],throwOnError:false});}"><\/script>',
].join("\n");

function injectKaTeXIntoHTML(html) {
  const str = String(html || "");
  const lower = str.toLowerCase();
  if (lower.includes("katex") || lower.includes("mathjax")) return str;
  if (!str.includes("$$") && !str.includes("\\(") && !str.includes("\\[") && !str.includes("$")) return str;
  if (/<\/head>/i.test(str)) return str.replace(/<\/head>/i, `\n${KATEX_AUTO_SNIPPET}\n</head>`);
  if (/<\/body>/i.test(str)) return str.replace(/<\/body>/i, `\n${KATEX_AUTO_SNIPPET}\n</body>`);
  return `${str}\n${KATEX_AUTO_SNIPPET}`;
}

const artifactItemCache = new Map();

function extractArtifactsForItem(item) {
  if (!item || item.passed) return [];
  const bodyText = item.source === "web" ? (item.message || "") : (item.reply || "");
  const attLen = (item.attachments || []).length;
  const cacheKey = `${item.id}|${item.replied_at || item.created_at || ""}|${bodyText.length}|${attLen}`;
  const cached = artifactItemCache.get(cacheKey);
  if (cached) return cached;

  const out = [];
  const author = NAMES[item.source] || item.source || "비서";
  const ts = item.replied_at || item.created_at || "";

  for (const att of (item.attachments || [])) {
    const id = `att:${item.id}:${att.id}`;
    const name = att.filename || "attachment";
    const ext = (name.split(".").pop() || "").toLowerCase();
    let kind = "file";
    if (att.kind === "image" || /^(png|jpe?g|gif|webp)$/i.test(ext)) kind = "image";
    else if (att.kind === "video" || /^(mp4|mov|m4v|webm|ogv)$/i.test(ext)) kind = "video";
    else if (att.kind === "audio" || /^(mp3|m4a|wav|ogg|aac|flac)$/i.test(ext)) kind = "audio";
    else if (ext === "html" || ext === "htm") kind = "html_url";
    else if (ext === "svg") kind = "svg_url";
    out.push({
      id, name, source: item.source || "web", author, kind,
      ext: ext || att.kind || "file", url: att.url, content: null, ts,
    });
  }

  if (bodyText.includes("```")) {
    const { fences } = parseCodeFences(bodyText);
    let blockIdx = 0;
    for (const block of fences) {
      const langRaw = block.lang;
      const code = block.body;
      if (!code || code.length < 24) continue;
      if (langRaw === "markdown" || langRaw === "md" || langRaw === "text" || langRaw === "txt") continue;
      blockIdx += 1;
      const lowerCode = code.toLowerCase();
      const ext = CODE_EXT_MAP[langRaw]
        || (lowerCode.startsWith("<!doctype") || lowerCode.startsWith("<html") ? "html"
          : (lowerCode.startsWith("<svg") ? "svg" : (langRaw || "txt")));
      if (ext === "txt" && !langRaw) continue;
      const id = `code:${item.id}:${blockIdx}`;
      const kind = (ext === "html" || ext === "svg") ? ext : "code";
      const safeAuthor = (item.source || "agent").toLowerCase();
      const titleName = (!block.name && ext === "html") ? extractHtmlTitleFilename(code) : "";
      const filename = block.name || titleName || `${safeAuthor}-file-${blockIdx}.${ext}`;
      const offloadMatch = code.match(/<!--\s*ai-office-html-artifact:(ha_[0-9a-f]{16,32})\s*-->/i);
      const htmlArtifactId = offloadMatch ? offloadMatch[1] : null;
      const resolvedContent = htmlArtifactId
        ? (htmlArtifactContentCache.get(htmlArtifactId) || null)
        : code;
      out.push({
        id, name: filename, source: item.source || "web",
        author, kind, ext, url: null, content: resolvedContent, htmlArtifactId, ts,
      });
    }
  }

  if (artifactItemCache.size > 300) {
    const firstKey = artifactItemCache.keys().next().value;
    if (firstKey !== undefined) artifactItemCache.delete(firstKey);
  }
  artifactItemCache.set(cacheKey, out);
  return out;
}

function extractWorkspaceArtifacts(items) {
  const out = [];
  for (const item of (items || [])) {
    const found = extractArtifactsForItem(item);
    for (const art of found) out.push(art);
  }
  return out;
}
