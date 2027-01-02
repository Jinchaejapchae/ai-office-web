"use strict";

// 스킬 · MCP 스토어.

// ------------------------------------------------------------------ GitHub 스킬 · MCP 스토어
let skillsCatalogData = [];
let skillsInstalledData = [];
let skillsFilterKind = "all";

function updateSkillsNavBadge() {
  const activeCount = skillsInstalledData.filter((x) => x && x.enabled !== false).length;
  const sub = document.querySelector('[data-snav-sub="skills"]');
  if (sub) sub.textContent = skillsInstalledData.length ? `${activeCount}개 활성` : "GitHub 스킬 설치";
  const chip = $("#skills-active-chip");
  if (chip) {
    chip.hidden = !skillsInstalledData.length;
    chip.textContent = `${activeCount}/${skillsInstalledData.length} 활성`;
  }
}

function renderSkillsStore() {
  updateSkillsNavBadge();
  const instWrap = $("#skills-installed-wrap");
  const instList = $("#skills-installed-list");
  const catList = $("#skills-catalog-list");
  if (!instList || !catList) return;

  instList.textContent = "";
  if (instWrap) instWrap.hidden = !skillsInstalledData.length;
  const installedIds = new Set(skillsInstalledData.map((x) => x.id));

  for (const sk of skillsInstalledData) {
    const row = document.createElement("div");
    row.className = "skill-card-row";

    const left = document.createElement("div");
    left.className = "skill-card-main";
    const head = document.createElement("div");
    head.className = "skill-card-head";
    const nameEl = document.createElement("strong");
    nameEl.textContent = sk.name || sk.id;
    const tag = document.createElement("span");
    tag.className = `skill-kind-tag ${sk.kind === "mcp" ? "is-mcp" : ""}`;
    tag.textContent = sk.kind === "mcp" ? "MCP" : "스킬";
    head.append(nameEl, tag);
    const desc = document.createElement("small");
    desc.textContent = sk.description || "";
    left.append(head, desc);

    const acts = document.createElement("div");
    acts.className = "skill-card-acts";

    const tog = document.createElement("button");
    tog.type = "button";
    const enabled = sk.enabled !== false;
    tog.className = `tool skill-toggle-btn ${enabled ? "is-on" : ""}`;
    tog.textContent = enabled ? "켜짐" : "꺼짐";
    tog.addEventListener("click", () => toggleRoomSkill(sk.id, !enabled));
    acts.appendChild(tog);

    if (sk.mcp_command) {
      const cp = document.createElement("button");
      cp.type = "button";
      cp.className = "tool";
      cp.textContent = "명령 복사";
      cp.title = sk.mcp_command;
      cp.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(sk.mcp_command);
          setStatus(`MCP 설치 명령 복사 완료: ${sk.name}`);
        } catch {}
      });
      acts.appendChild(cp);
    }

    const del = document.createElement("button");
    del.type = "button";
    del.className = "tool danger";
    del.textContent = "삭제";
    del.addEventListener("click", () => deleteRoomSkill(sk.id));
    acts.appendChild(del);

    row.append(left, acts);
    instList.appendChild(row);
  }

  catList.textContent = "";
  const filtered = skillsCatalogData.filter((item) => {
    if (skillsFilterKind === "skill") return item.kind !== "mcp";
    if (skillsFilterKind === "mcp") return item.kind === "mcp";
    return true;
  });
  for (const item of filtered) {
    const row = document.createElement("div");
    row.className = "skill-card-row";

    const left = document.createElement("div");
    left.className = "skill-card-main";
    const head = document.createElement("div");
    head.className = "skill-card-head";
    const nameEl = document.createElement("strong");
    nameEl.textContent = item.name;
    const tag = document.createElement("span");
    tag.className = `skill-kind-tag ${item.kind === "mcp" ? "is-mcp" : ""}`;
    tag.textContent = item.kind === "mcp" ? "MCP" : (item.category || "스킬");
    head.append(nameEl, tag);
    const desc = document.createElement("small");
    desc.textContent = item.description || "";
    left.append(head, desc);

    const acts = document.createElement("div");
    acts.className = "skill-card-acts";
    if (installedIds.has(item.id)) {
      const done = document.createElement("span");
      done.className = "agent-status-chip is-ok";
      done.textContent = "설치됨";
      acts.appendChild(done);
    } else {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cb-insert-btn";
      btn.textContent = "설치";
      btn.addEventListener("click", () => installRoomSkill({ catalog_id: item.id }, item.name));
      acts.appendChild(btn);
    }

    row.append(left, acts);
    catList.appendChild(row);
  }
}

async function loadRoomSkills() {
  if (!sessionToken) return;
  try {
    const resp = await fetch(CONFIG.RELAY_URL + "/api/chat/skills", {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    if (!resp.ok) return;
    const data = await resp.json();
    skillsCatalogData = Array.isArray(data.catalog) ? data.catalog : [];
    skillsInstalledData = Array.isArray(data.installed) ? data.installed : [];
    renderSkillsStore();
  } catch {}
}

async function installRoomSkill(payload, label) {
  if (!sessionToken) return;
  const hint = $("#skills-hint");
  if (hint) hint.textContent = `'${label || "GitHub 스킬"}' 설치 중...`;
  try {
    const resp = await fetch(CONFIG.RELAY_URL + "/api/chat/skills/install", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify(payload),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.detail || `HTTP ${resp.status}`);
    if (Array.isArray(data.installed)) skillsInstalledData = data.installed;
    renderSkillsStore();
    if (hint) hint.textContent = `✓ '${(data.skill && data.skill.name) || label}' 설치 완료! 이제 방의 모든 비서가 바로 사용합니다.`;
  } catch (e) {
    if (hint) hint.textContent = `설치 실패: ${e.message || e}`;
  }
}

async function toggleRoomSkill(id, enabled) {
  if (!sessionToken) return;
  try {
    const resp = await fetch(CONFIG.RELAY_URL + "/api/chat/skills/toggle", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({ id, enabled }),
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.ok && Array.isArray(data.installed)) {
      skillsInstalledData = data.installed;
      renderSkillsStore();
    }
  } catch {}
}

async function deleteRoomSkill(id) {
  if (!sessionToken) return;
  try {
    const resp = await fetch(CONFIG.RELAY_URL + `/api/chat/skills/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.ok && Array.isArray(data.installed)) {
      skillsInstalledData = data.installed;
      renderSkillsStore();
      const hint = $("#skills-hint");
      if (hint) hint.textContent = "스킬을 제거했습니다.";
    }
  } catch {}
}

$("#skill-gh-install-btn")?.addEventListener("click", () => {
  const inp = $("#skill-gh-input");
  const url = inp ? inp.value.trim() : "";
  if (!url) return;
  installRoomSkill({ github_url: url }, url).then(() => {
    if (inp) inp.value = "";
  });
});
$("#skill-gh-input")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    $("#skill-gh-install-btn")?.click();
  }
});
$$(".skills-filter-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    skillsFilterKind = btn.dataset.skillFilter || "all";
    $$(".skills-filter-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
    renderSkillsStore();
  });
});
