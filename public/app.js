(() => {
  // public/app/config.ts
  var API_BASE = "";
  var CONTRACT = "agent-search/1";
  var DEFAULT_ROLE = "general";
  var CACHE_TTL_MS = 3e5;
  var REQUEST_TIMEOUT_MS = 17500;
  var ROLES = [
    { value: "general", label: "General", description: "Balanced retrieval across all topics" },
    { value: "finance", label: "Finance", description: "Cost, pricing, and billing signals" },
    { value: "engineering", label: "Engineering", description: "Technical limits, runtime, quotas" },
    { value: "security", label: "Security", description: "Isolation, sandbox, compliance signals" },
    { value: "research", label: "Research", description: "Citations, evidence, source depth" },
    { value: "custom", label: "Custom", description: "Enter your own role context" }
  ];
  var STORAGE_KEY = "binary-engine-conversations";
  var MAX_HISTORY = 50;

  // public/app/service.ts
  var SearchService = class {
    base;
    cache = /* @__PURE__ */ new Map();
    constructor(base = API_BASE) {
      this.base = base;
    }
    cacheKey(query, role) {
      return `${role}\0${query}`;
    }
    async post(path, body, timeoutMs = REQUEST_TIMEOUT_MS) {
      const controller = new AbortController();
      const deadline = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(`${this.base}${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: controller.signal
        });
        const data = await response.json();
        if (!response.ok || data.error) {
          throw new Error(
            data.error?.message || `Request failed (${response.status})`
          );
        }
        return data;
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          throw new Error("Request timed out. Try again.");
        }
        if (err instanceof TypeError && err.message === "Failed to fetch") {
          throw new Error("Backend is unreachable. Is the search server running?");
        }
        throw err instanceof Error ? err : new Error(String(err));
      } finally {
        clearTimeout(deadline);
      }
    }
    async search(query, role) {
      const key = this.cacheKey(query, role);
      const cached = this.cache.get(key);
      if (cached && cached.expires > Date.now()) {
        return { results: cached.data.results ?? [], latencyMs: 0, fromCache: true };
      }
      const start = performance.now();
      const data = await this.post("/find", {
        contract: CONTRACT,
        query,
        role
      });
      const results = data.results ?? [];
      const latencyMs = Math.round(performance.now() - start);
      this.cache.set(key, { data, expires: Date.now() + CACHE_TTL_MS });
      return { results, latencyMs, fromCache: false };
    }
    async inspect(url, query) {
      return this.post("/inspect", {
        contract: CONTRACT,
        url,
        query
      });
    }
    async open(url, sliceId) {
      return this.post("/open", {
        contract: CONTRACT,
        url,
        slice_id: sliceId
      });
    }
    async research(query, mode, role, provider, forceRefresh = false) {
      return this.post(
        "/research",
        { query, mode, role, forceRefresh, ...provider ? { provider } : {} },
        9e4
      );
    }
    async health() {
      const response = await fetch(`${this.base}/health`, {
        cache: "no-store"
      });
      const data = await response.json();
      if (!response.ok)
        throw new Error(`Health request failed (${response.status}).`);
      return data;
    }
    async usage() {
      const response = await fetch(`${this.base}/usage`, {
        cache: "no-store"
      });
      const data = await response.json();
      if (!response.ok)
        throw new Error(`Usage request failed (${response.status}).`);
      return data;
    }
    clearCache() {
      this.cache.clear();
    }
  };
  var searchService = new SearchService();

  // public/app/app.ts
  var $ = (sel, root = document) => root.querySelector(sel);
  var $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  var app = $("#app");
  var conversations = loadConversations();
  var activeId = conversations.length > 0 ? conversations[0].id : null;
  var currentRole = DEFAULT_ROLE;
  var customRoleValue = "";
  var activePanel = null;
  var lastQuery = "";
  var lastResults = [];
  var lastLatency = 0;
  var searchError = null;
  var searchDraft = "";
  var serviceHealth = null;
  var serviceHealthError = null;
  function loadConversations() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    } catch {
    }
    return [];
  }
  function saveConversations() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(conversations.slice(0, MAX_HISTORY))
      );
    } catch {
    }
  }
  function escapeHtml(s) {
    const div = document.createElement("div");
    div.textContent = s;
    return div.innerHTML;
  }
  function domainFromUrl(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return url;
    }
  }
  function formatTime(ms) {
    return new Date(ms).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit"
    });
  }
  function activeRoleValue() {
    if (currentRole === "custom") return customRoleValue.trim() || "custom";
    return currentRole;
  }
  function renderRoleSelector(container) {
    const showCustom = currentRole === "custom";
    const optionsHtml = ROLES.map((r) => {
      const active = currentRole === r.value;
      return `
      <button type="button" class="chip ${active ? "chip-active" : ""}" role="option" aria-pressed="${active}" data-role="${escapeHtml(r.value)}">
        ${escapeHtml(r.label)}
        ${active ? '<span class="chip-check">\u2713</span>' : ""}
      </button>
    `;
    }).join("");
    const customInput = showCustom ? `<div class="custom-role-box">
        <label class="field-label">Custom role</label>
        <input type="text" id="custom-role-input" class="field-input" value="${escapeHtml(customRoleValue)}" placeholder="e.g. Policy analyst" />
        <p class="field-hint">Sent to the backend as the role field.</p>
      </div>` : "";
    container.innerHTML = `
    <div class="card">
      <div class="card-header"><span class="card-title">Search role</span></div>
      <div class="role-grid">${optionsHtml}</div>
      ${customInput}
    </div>
  `;
    $$(".chip", container).forEach((el) => {
      el.addEventListener("click", () => {
        const role = el.getAttribute("data-role");
        currentRole = role;
        if (role !== "custom") customRoleValue = "";
        render();
      });
    });
    const input = $("#custom-role-input");
    if (input) {
      input.addEventListener("input", () => {
        customRoleValue = input.value;
        currentRole = "custom";
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          const searchInput = $("#welcome-search-input");
          if (searchInput) doSearch(searchInput);
        }
      });
    }
  }
  function renderConversationList(container) {
    const items = conversations.slice().sort((a, b) => b.timestamp - a.timestamp).map((c) => {
      const active = c.id === activeId;
      return `
        <div class="conv-item ${active ? "conv-active" : ""}" data-id="${escapeHtml(c.id)}">
          <div class="conv-title">${escapeHtml(c.title || c.query)}</div>
          <div class="conv-meta">${escapeHtml(c.role)} \u2022 ${formatTime(c.timestamp)}</div>
          <button type="button" class="conv-delete" title="Delete" aria-label="Delete conversation" data-id="${escapeHtml(c.id)}">\xD7</button>
        </div>
      `;
    }).join("");
    container.innerHTML = `
    <div class="history-header">
      <span class="section-title">History</span>
      <button type="button" class="btn-icon" id="new-chat-btn" title="New chat">+</button>
    </div>
    <div class="history-list">${items.length ? items : '<div class="empty">No conversations yet.</div>'}</div>
  `;
    $$(".conv-item", container).forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target.closest(".conv-delete")) return;
        const id = el.getAttribute("data-id");
        openConversation(id);
      });
    });
    $$(".conv-delete", container).forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = el.getAttribute("data-id");
        deleteConversation(id);
      });
    });
    $("#new-chat-btn")?.addEventListener("click", () => {
      activeId = null;
      customRoleValue = "";
      currentRole = DEFAULT_ROLE;
      activePanel = null;
      render();
    });
  }
  function openConversation(id) {
    const c = conversations.find((x) => x.id === id);
    if (!c) return;
    activeId = id;
    currentRole = c.role;
    customRoleValue = c.role === "custom" ? c.query : "";
    lastQuery = c.query;
    lastResults = c.results;
    lastLatency = c.latencyMs;
    activePanel = "chat";
    render();
  }
  function deleteConversation(id) {
    if (activeId === id) activeId = null;
    conversations = conversations.filter((x) => x.id !== id);
    saveConversations();
    render();
  }
  function renderAnalytics(container) {
    const totalSearches = conversations.length;
    const totalResults = conversations.reduce((sum, c) => sum + c.results.length, 0);
    const avgLatency = totalSearches > 0 ? Math.round(
      conversations.reduce((sum, c) => sum + c.latencyMs, 0) / totalSearches
    ) : 0;
    const roleCounts = {};
    for (const c of conversations) {
      roleCounts[c.role] = (roleCounts[c.role] || 0) + 1;
    }
    container.innerHTML = `
    <div class="analytics-grid">
      <div class="metric-card">
        <div class="metric-value">${totalSearches}</div>
        <div class="metric-label">Total searches</div>
      </div>
      <div class="metric-card">
        <div class="metric-value">${totalResults}</div>
        <div class="metric-label">Results retrieved</div>
      </div>
      <div class="metric-card">
        <div class="metric-value">${avgLatency} ms</div>
        <div class="metric-label">Avg retrieval latency</div>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><span class="card-title">Research usage</span><span class="efficiency-sub">Current server process only</span></div>
      <div id="research-usage" class="analytics-grid"><div class="empty">Loading measured usage\u2026</div></div>
    </div>

    <div class="card">
      <div class="card-header"><span class="card-title">Role distribution</span></div>
      <div class="role-distribution">
        ${Object.entries(roleCounts).map(([role, count]) => {
      const pct = totalSearches > 0 ? Math.round(count / totalSearches * 100) : 0;
      const label = ROLES.find((r) => r.value === role)?.label || role;
      return `
              <div class="role-dist-item">
                <span class="role-dist-name">${escapeHtml(label)}</span>
                <div class="role-dist-bar"><div class="role-dist-fill" style="width:${pct}%"></div></div>
                <span class="role-dist-pct">${count} (${pct}%)</span>
              </div>
            `;
    }).join("") || '<div class="empty">No searches yet.</div>'}
      </div>
    </div>

    <div class="card">
      <div class="card-header"><span class="card-title">Recent searches</span></div>
      <div class="search-list">
        ${conversations.slice().sort((a, b) => b.timestamp - a.timestamp).slice(0, 10).map(
      (c) => `
          <div class="search-item" data-id="${escapeHtml(c.id)}">
            <div class="search-title">${escapeHtml(c.query)}</div>
            <div class="search-meta">${escapeHtml(c.role)} \u2022 ${c.results.length} results \u2022 ${formatTime(c.timestamp)}</div>
          </div>
        `
    ).join("") || '<div class="empty">No searches yet.</div>'}
      </div>
    </div>
  `;
    const usagePanel = $("#research-usage", container);
    void searchService.usage().then((usage) => {
      if (!usagePanel) return;
      usagePanel.innerHTML = `
        <div class="metric-card"><div class="metric-value">${usage.requests}</div><div class="metric-label">LLM requests</div></div>
        <div class="metric-card"><div class="metric-value">${usage.promptTokens.toLocaleString()}</div><div class="metric-label">Prompt tokens</div></div>
        <div class="metric-card"><div class="metric-value">${usage.outputTokens.toLocaleString()}</div><div class="metric-label">Output tokens</div></div>
        <div class="metric-card"><div class="metric-value">${usage.totalTokens.toLocaleString()}</div><div class="metric-label">Total tokens</div></div>
        <div class="metric-card"><div class="metric-value">${usage.averageTokensPerRequest.toLocaleString()}</div><div class="metric-label">Average tokens / request</div></div>
        <div class="metric-card"><div class="metric-value">${usage.estimatedCost === null ? "Unavailable" : `${usage.currency} ${usage.estimatedCost.toFixed(6)}`}</div><div class="metric-label">${usage.estimatedCost === null ? "Cost (no complete pricing data)" : "Estimated cost"}</div></div>
        <div class="metric-card"><div class="metric-value">${usage.averageLatencyMs} ms</div><div class="metric-label">Average model latency</div></div>
        <div class="metric-card"><div class="metric-value">${usage.searchApiCalls}</div><div class="metric-label">Tavily search calls</div></div>
        <div class="metric-card"><div class="metric-value">${usage.extractionApiCalls}</div><div class="metric-label">Tavily extraction calls</div></div>
        <div class="metric-card"><div class="metric-value">${usage.retrievedChunks} / ${usage.selectedChunks}</div><div class="metric-label">Retrieved / sent chunks</div></div>
        <div class="metric-card"><div class="metric-value">${usage.cacheHits} / ${usage.cacheMisses}</div><div class="metric-label">Cache hits / misses</div></div>
      `;
    }).catch((error) => {
      if (!usagePanel) return;
      const message = error instanceof Error ? error.message : String(error);
      usagePanel.innerHTML = `<div class="error-box">${escapeHtml(message)}</div>`;
    });
    $$(".search-item", container).forEach((el) => {
      el.addEventListener("click", () => {
        const id = el.getAttribute("data-id");
        openConversation(id);
        const sidebar = $("#sidebar");
        if (sidebar) sidebar.classList.remove("open");
        if (window.innerWidth < 768) {
          const chatPanel = $("#chat-panel");
          if (chatPanel) chatPanel.classList.remove("show-panel");
        }
      });
    });
  }
  function renderWelcome(container) {
    const examples = [
      "Freight cutoff",
      "What is the Cloudflare Workers paid plan?",
      "Compare the technical limits of Cloudflare Workers.",
      "Explain the security model of Cloudflare Workers.",
      "What are the pricing differences between these services?"
    ];
    container.innerHTML = `
    <div class="welcome">
      <div class="welcome-badge">Binary Engine Search</div>
      <h1>Search smarter.<br /><span class="welcome-emphasis">Process less.</span></h1>
      <p class="welcome-sub">Search your local index or research live web sources with a server-configured Gemini or Groq model.</p>

      <div class="welcome-search">
        <textarea id="welcome-search-input" class="field-input" rows="3" placeholder="Ask a detailed question..." aria-label="Search query">${searchError ? escapeHtml(searchDraft || lastQuery) : ""}</textarea>
      </div>
      <label class="field-label" for="research-provider">LLM provider</label>
      <select id="research-provider" class="field-input research-provider">${providerOptions()}</select>
      <div class="research-actions">
        <button type="button" class="btn-outline" id="welcome-search-btn">Search local index</button>
        <button type="button" class="btn-primary" data-research-mode="web">Research live web</button>
        <button type="button" class="btn-outline" data-research-mode="local-index">Research local index</button>
      </div>
      <div class="field-hint">Web research requires Tavily and a configured LLM key in the server-side .env file. Keys are never sent to the browser.</div>
      <div id="service-health-status" class="field-hint" aria-live="polite"></div>
      <div id="welcome-search-status" class="search-status" aria-live="polite">${searchError ? `Search failed: ${escapeHtml(searchError)}` : ""}</div>
      <div id="role-selector"></div>

      <div class="example-grid">
        ${examples.map(
      (q) => `
          <button type="button" class="example-chip" data-query="${escapeHtml(q)}">${escapeHtml(q)}</button>
        `
    ).join("")}
      </div>

      <div class="welcome-hint">Choose a role, enter a query, and press Enter or Search.</div>
    </div>
  `;
    const roleSelector = $("#role-selector", container);
    if (roleSelector) renderRoleSelector(roleSelector);
    const input = $("#welcome-search-input", container);
    const button = $("#welcome-search-btn", container);
    const submit = () => {
      if (input) void doSearch(input);
    };
    input?.addEventListener("input", () => {
      if (input) searchDraft = input.value;
    });
    input?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submit();
      }
    });
    button?.addEventListener("click", submit);
    $$(".research-actions [data-research-mode]", container).forEach((researchButton) => {
      researchButton.addEventListener("click", () => {
        if (input)
          void doResearch(
            input,
            researchButton.getAttribute("data-research-mode")
          );
      });
    });
    $$(".example-chip", container).forEach((el) => {
      el.addEventListener("click", () => {
        const q = el.getAttribute("data-query");
        if (!input) return;
        input.value = q;
        submit();
      });
    });
  }
  function renderAgentActivity(container, stage, detail) {
    const stages = [
      { key: "understanding", label: "Understanding query", real: true },
      { key: "role", label: "Applying role context", real: true },
      { key: "searching", label: "Searching indexed documents", real: true },
      { key: "ranking", label: "Ranking evidence", real: true },
      { key: "presenting", label: "Preparing response", real: true },
      { key: "done", label: "Completed", real: true }
    ];
    let html = '<div class="card"><div class="card-header"><span class="card-title">Agent activity</span></div><div class="activity-list">';
    for (const s of stages) {
      const active = stage === s.key;
      const done = stage === "done" && (s.key === "ranking" || s.key === "presenting" || s.key === "done");
      const cls = active ? "activity-active" : done ? "activity-done" : "activity-pending";
      const indicator = realStage(s.key) ? '<span class="activity-real">\u25CF</span>' : '<span class="activity-ui">\u25CB</span>';
      html += `
      <div class="activity-item ${cls}">
        <span class="activity-dot">${indicator}</span>
        <div class="activity-text"><strong>${escapeHtml(s.label)}</strong>${active ? `<span class="activity-detail"> \u2014 ${escapeHtml(detail)}</span>` : ""}</div>
      </div>
    `;
    }
    html += '<div class="activity-legend"><span class="activity-legend-real">\u25CF</span> backend operation &nbsp; <span class="activity-legend-ui">\u25CB</span> UI stage</div></div></div>';
    container.innerHTML = html;
  }
  function realStage(key) {
    return key === "searching" || key === "ranking";
  }
  function renderResultCard(container, r, idx) {
    const title = r.title || "(no title)";
    const snippet = r.snippet || r.content || "";
    const domain = r.url ? domainFromUrl(r.url) : "";
    const why = r.why ? ` <span class="result-why">${escapeHtml(r.why)}</span>` : "";
    container.innerHTML = `
    <div class="result-card" data-idx="${idx}">
      <div class="result-head">
        <span class="result-num">${idx + 1}</span>
        <a href="${escapeHtml(r.url)}" target="_blank" rel="noopener" class="result-title">${escapeHtml(title)}</a>${why}
      </div>
      <div class="result-meta">
        <span class="result-domain">${escapeHtml(domain)}</span>
        ${r.trust != null ? `<span class="result-trust">\xB7 trust ${r.trust}</span>` : ""}
      </div>
      <div class="result-snippet">${escapeHtml(snippet)}</div>
      <div class="result-actions">
        <a href="${escapeHtml(r.url)}" target="_blank" rel="noopener" class="btn-small">Open source</a>
        <button type="button" class="btn-small btn-copy-url" data-url="${escapeHtml(r.url)}">Copy link</button>
      </div>
    </div>
  `;
    $$(".btn-copy-url", container).forEach((btn) => {
      btn.addEventListener("click", () => {
        const url = btn.getAttribute("data-url");
        navigator.clipboard.writeText(url);
      });
    });
  }
  function renderAnswerPanel(container, results, query) {
    const sourcesSection = results.length ? `<div class="sources-section">
        <div class="sources-header">
          <span class="sources-title">Sources used (${results.length})</span>
          <button type="button" class="btn-small" id="sources-toggle">Collapse all</button>
        </div>
        <div class="sources-list">
          ${results.map(
      (r, i) => `
            <div class="source-card" data-idx="${i}">
              <div class="source-head">
                <a href="${escapeHtml(r.url)}" target="_blank" rel="noopener" class="source-title">${escapeHtml(r.title || "(no title)")}</a>
                <button type="button" class="source-toggle" aria-expanded="true">Expand</button>
              </div>
              <div class="source-meta">
                <span class="source-domain">${escapeHtml(domainFromUrl(r.url))}</span>
                ${r.trust != null ? `<span class="source-trust">trust ${r.trust}</span>` : ""}
              </div>
              <div class="source-content">
                <div class="source-snippet">${escapeHtml(r.snippet || r.content || "")}</div>
                <div class="source-actions">
                  <a href="${escapeHtml(r.url)}" target="_blank" rel="noopener" class="btn-small">Open</a>
                  <button type="button" class="btn-small btn-copy-url" data-url="${escapeHtml(r.url)}">Copy URL</button>
                  <button type="button" class="btn-small btn-inspect-source" data-url="${escapeHtml(r.url)}">Inspect evidence</button>
                </div>
                <div class="source-evidence" aria-live="polite"></div>
              </div>
            </div>
          `
    ).join("")}
        </div>
      </div>` : `<div class="empty">No sources returned.</div>`;
    container.innerHTML = `
    <div class="answer-panel">
      <div class="answer-header">
        <span class="answer-title">Answer</span>
        <span class="answer-meta">${results.length} result${results.length === 1 ? "" : "s"} retrieved</span>
      </div>
      <div class="answer-body">
        <div class="answer-note">
          The engine returns retrieved documents, not a synthesized answer. Each result below is evidence matched to your query.
        </div>
        ${sourcesSection}
      </div>
      <div class="answer-actions">
        <button type="button" class="btn-primary" id="btn-copy-answer">Copy response</button>
        <button type="button" class="btn-outline" id="btn-search-again">Search again</button>
      </div>
    </div>
  `;
    $$(".source-toggle", container).forEach((btn) => {
      btn.addEventListener("click", (e) => {
        const card = e.target.closest(".source-card");
        if (!card) return;
        const content = card.querySelector(".source-content");
        const expanded = btn.getAttribute("aria-expanded") === "true";
        if (content) content.style.display = expanded ? "none" : "block";
        btn.setAttribute("aria-expanded", String(!expanded));
        btn.textContent = !expanded ? "Collapse" : "Expand";
      });
    });
    $$(".btn-copy-url", container).forEach((btn) => {
      btn.addEventListener("click", () => {
        const url = btn.getAttribute("data-url");
        navigator.clipboard.writeText(url);
      });
    });
    $$(".btn-inspect-source", container).forEach((btn) => {
      btn.addEventListener("click", async () => {
        const card = btn.closest(".source-card");
        const panel = card?.querySelector(".source-evidence");
        const url = btn.getAttribute("data-url");
        if (!panel || !url) return;
        btn.setAttribute("aria-busy", "true");
        btn.disabled = true;
        panel.innerHTML = '<div class="evidence-loading">Loading evidence outline\u2026</div>';
        try {
          const response = await searchService.inspect(url, query);
          const warnings = (response.warnings ?? []).map(
            (warning) => `<div class="evidence-warning">${escapeHtml(
              warning.detail ? `${warning.code}: ${warning.detail}` : warning.code
            )}</div>`
          ).join("");
          const outline = response.outline ?? [];
          panel.innerHTML = `
          ${warnings}
          ${outline.length ? outline.map(
            (item) => `
                      <div class="evidence-outline-item">
                        <div class="evidence-outline-title">${escapeHtml(item.title)}</div>
                        <div class="evidence-outline-meta">${escapeHtml(item.kind)}${item.tokens != null ? ` \xB7 ${item.tokens} tokens` : ""}</div>
                        <button type="button" class="btn-small btn-open-evidence" data-slice-id="${escapeHtml(item.slice_id)}">Open evidence</button>
                        <div class="evidence-open" aria-live="polite"></div>
                      </div>
                    `
          ).join("") : '<div class="empty">No evidence sections returned.</div>'}
        `;
          $$(".btn-open-evidence", panel).forEach((openButton) => {
            openButton.addEventListener("click", async () => {
              const sliceId = openButton.getAttribute("data-slice-id");
              const item = openButton.closest(".evidence-outline-item");
              const content = item?.querySelector(".evidence-open");
              if (!sliceId || !content) return;
              openButton.disabled = true;
              content.textContent = "Loading evidence\u2026";
              try {
                const opened = await searchService.open(url, sliceId);
                const openWarnings = (opened.warnings ?? []).map(
                  (warning) => `<div class="evidence-warning">${escapeHtml(
                    warning.detail ? `${warning.code}: ${warning.detail}` : warning.code
                  )}</div>`
                ).join("");
                content.innerHTML = `
                ${openWarnings}
                <div class="evidence-kind">${escapeHtml(opened.kind || "Evidence")}</div>
                <pre>${escapeHtml(opened.content || "")}</pre>
              `;
              } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                content.innerHTML = `<div class="error-box">${escapeHtml(message)}</div>`;
              } finally {
                ;
                openButton.disabled = false;
              }
            });
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          panel.innerHTML = `<div class="error-box">${escapeHtml(message)}</div>`;
        } finally {
          btn.removeAttribute("aria-busy");
          btn.disabled = false;
        }
      });
    });
    $("#sources-toggle")?.addEventListener("click", () => {
      const toggle = $("#sources-toggle");
      if (!toggle) return;
      const collapsing = toggle.textContent === "Collapse all";
      $$(".source-content", container).forEach((c) => {
        ;
        c.style.display = collapsing ? "none" : "block";
      });
      $$(".source-toggle", container).forEach((t) => {
        t.setAttribute("aria-expanded", String(!collapsing));
        t.textContent = !collapsing ? "Collapse" : "Expand";
      });
      toggle.textContent = collapsing ? "Expand all" : "Collapse all";
    });
    $("#btn-copy-answer")?.addEventListener("click", () => {
      const text = results.map((r, i) => {
        return `${i + 1}. ${r.title || "(no title)"}
${r.url}
${r.snippet || r.content || ""}
`;
      }).join("\n");
      navigator.clipboard.writeText(`Search: ${query}

${text}`);
    });
    $("#btn-search-again")?.addEventListener("click", () => {
      const input = $("#search-input");
      if (input) input.focus();
    });
  }
  function renderEfficiency(container) {
    container.innerHTML = `
    <div class="card">
      <div class="card-header"><span class="card-title">Index retrieval</span></div>
      <p>Index search returns ranked evidence and does not call an LLM. Use Research web or Research local index to generate a cited answer and record provider token usage.</p>
    </div>
  `;
  }
  function providerOptions() {
    const configured = serviceHealth?.providers ?? {};
    const defaultProvider = serviceHealth?.provider || "server default";
    const label = (provider) => {
      const info = configured[provider];
      return info?.configured ? `${provider} \u2014 ${info.model}` : `${provider} \u2014 not configured`;
    };
    return `
    <option value="">Server default (${escapeHtml(defaultProvider)})</option>
    <option value="gemini" ${configured.gemini?.configured ? "" : "disabled"}>${escapeHtml(label("gemini"))}</option>
    <option value="groq" ${configured.groq?.configured ? "" : "disabled"}>${escapeHtml(label("groq"))}</option>
  `;
  }
  function renderResearchAnswer(container, research) {
    const citationsById = new Map(
      research.citations.map((citation) => [citation.sourceId, citation])
    );
    const answer = escapeHtml(research.answer).replace(/\[S(\d+)\]/g, (tag, number) => {
      const citation = citationsById.get(`S${number}`);
      return citation ? `<a class="inline-citation" href="${escapeHtml(citation.url)}" target="_blank" rel="noopener" title="${escapeHtml(citation.title)}">[S${number}]</a>` : "";
    }).replace(/\n/g, "<br>");
    const charts = research.charts.map((chart) => {
      const width = 620;
      const height = 230;
      const plotHeight = 150;
      const max = Math.max(...chart.values, 1);
      const gap = 12;
      const barWidth = Math.max(8, (width - 80 - gap * chart.values.length) / chart.values.length);
      const points = chart.values.map((value, index) => {
        const x = 55 + index * (barWidth + gap) + barWidth / 2;
        const y = 175 - Math.max(0, value) / max * plotHeight;
        return `${x},${y}`;
      });
      const bars = chart.values.map((value, index) => {
        const x = 55 + index * (barWidth + gap);
        const barHeight = Math.max(1, Math.max(0, value) / max * plotHeight);
        const label = chart.labels[index] || "";
        return `<g><rect x="${x}" y="${175 - barHeight}" width="${barWidth}" height="${barHeight}" rx="3" fill="#6c7cff"><title>${escapeHtml(label)}: ${value} ${escapeHtml(chart.unit)}</title></rect><text x="${x + barWidth / 2}" y="195" text-anchor="middle" class="chart-label">${escapeHtml(label.slice(0, 14))}</text></g>`;
      }).join("");
      const marks = chart.type === "line" ? `<polyline points="${points.join(" ")}" fill="none" stroke="#6c7cff" stroke-width="3" />${points.map((point, index) => `<circle cx="${point.split(",")[0]}" cy="${point.split(",")[1]}" r="4" fill="#6c7cff"><title>${escapeHtml(chart.labels[index] || "")}: ${chart.values[index]} ${escapeHtml(chart.unit)}</title></circle><text x="${point.split(",")[0]}" y="195" text-anchor="middle" class="chart-label">${escapeHtml((chart.labels[index] || "").slice(0, 14))}</text>`).join("")}` : bars;
      return `
      <div class="card research-visual">
        <div class="card-header"><span class="card-title">${escapeHtml(chart.title)}</span><span class="efficiency-sub">Source ${escapeHtml(chart.sourceId)}</span></div>
        <svg class="research-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(`${chart.title}: ${chart.yAxisLabel} by ${chart.xAxisLabel}`)}">
          <line x1="48" y1="25" x2="48" y2="176" stroke="currentColor" opacity=".35" />
          <line x1="48" y1="176" x2="${width - 12}" y2="176" stroke="currentColor" opacity=".35" />
          <text x="12" y="22" class="chart-axis">${escapeHtml(chart.yAxisLabel)}</text>
          ${marks}
          <text x="${width / 2}" y="${height - 4}" text-anchor="middle" class="chart-axis">${escapeHtml(chart.xAxisLabel)}</text>
        </svg>
        <a href="${escapeHtml(chart.sourceUrl)}" target="_blank" rel="noopener">Open source for chart data</a>
      </div>
    `;
    }).join("");
    const tables = research.tables.map((table) => `
    <div class="card research-visual">
      <div class="card-header"><span class="card-title">${escapeHtml(table.title)}</span><span class="efficiency-sub">Source ${escapeHtml(table.sourceId)}</span></div>
      <div class="research-table-wrap"><table class="research-table">
        <thead><tr>${table.headers.map((header) => `<th>${escapeHtml(header)}</th>`).join("")}</tr></thead>
        <tbody>${table.rows.map((row) => `<tr>${table.headers.map((_, index) => `<td>${escapeHtml(row[index] || "")}</td>`).join("")}</tr>`).join("")}</tbody>
      </table></div>
      <a href="${escapeHtml(table.sourceUrl)}" target="_blank" rel="noopener">Open source for table</a>
    </div>
  `).join("");
    const images = research.images.map((image) => `
    <figure class="research-image">
      <a href="${escapeHtml(image.sourceUrl)}" target="_blank" rel="noopener"><img src="${escapeHtml(image.url)}" alt="${escapeHtml(image.alt)}" loading="lazy" referrerpolicy="no-referrer" /></a>
      <figcaption>${escapeHtml(image.alt)} \xB7 ${escapeHtml(image.attribution)} \xB7 <a href="${escapeHtml(image.sourceUrl)}" target="_blank" rel="noopener">Source ${escapeHtml(image.sourceId)}</a></figcaption>
    </figure>
  `).join("");
    const evidence = research.chunks.map((chunk) => `
    <details class="research-evidence">
      <summary>${escapeHtml(chunk.sourceId)} \xB7 ${escapeHtml(chunk.title)} \u2014 ${escapeHtml(chunk.heading)}</summary>
      <pre>${escapeHtml(chunk.text)}</pre>
    </details>
  `).join("");
    const usage = research.usage ? `
      <div class="card research-usage">
        <div class="card-header"><span class="card-title">Provider usage</span><span class="efficiency-sub">${research.usage.usageIsActual ? "Provider-reported" : research.usage.tokenCountMethod === "provider-count-api" ? "Count API (not billed usage metadata)" : "Estimated token counts"}</span></div>
        <div class="metrics-grid">
          <div class="metric-card"><div class="metric-value">${research.usage.inputTokens.toLocaleString()}</div><div class="metric-label">Prompt tokens</div></div>
          <div class="metric-card"><div class="metric-value">${research.usage.contextTokens.toLocaleString()}</div><div class="metric-label">Context tokens (approx.)</div></div>
          <div class="metric-card"><div class="metric-value">${research.usage.systemPromptTokens.toLocaleString()}</div><div class="metric-label">System prompt (approx.)</div></div>
          <div class="metric-card"><div class="metric-value">${research.usage.outputTokens.toLocaleString()}</div><div class="metric-label">Output tokens</div></div>
          <div class="metric-card"><div class="metric-value">${research.usage.totalTokens.toLocaleString()}</div><div class="metric-label">Total tokens</div></div>
          <div class="metric-card"><div class="metric-value">${research.usage.cachedInputTokens.toLocaleString()}</div><div class="metric-label">Cached input tokens</div></div>
          <div class="metric-card"><div class="metric-value">${research.usage.reasoningTokens.toLocaleString()}</div><div class="metric-label">Reasoning tokens</div></div>
          <div class="metric-card"><div class="metric-value">${research.usage.latencyMs} ms</div><div class="metric-label">LLM latency</div></div>
          <div class="metric-card"><div class="metric-value">${research.usage.cost === null ? "Unavailable" : `${research.usage.cost.isEstimated ? "Est. " : ""}${research.usage.cost.currency} ${research.usage.cost.total.toFixed(6)}`}</div><div class="metric-label">LLM cost</div></div>
        </div>
        ${research.usage.cost ? `<p class="field-hint">Pricing source: <a href="${escapeHtml(research.usage.cost.pricingSource)}" target="_blank" rel="noopener">${escapeHtml(research.usage.cost.pricingSource)}</a> \xB7 Updated ${escapeHtml(research.usage.cost.pricingLastUpdated)}. Estimated token-derived costs are not provider invoices.</p>` : '<p class="field-hint">No matching model pricing is configured, so cost is unavailable.</p>'}
        <p class="field-hint">Tavily calls: ${research.metrics.searchApiCalls} searches, ${research.metrics.extractionApiCalls} extractions \xB7 ${research.metrics.retrievedChunks} chunks retrieved, ${research.metrics.selectedChunks} sent to the model.</p>
        <p class="field-hint">Provider request: ${escapeHtml(research.usage.requestId)} \xB7 ${escapeHtml(research.usage.timestamp)} \xB7 token method: ${escapeHtml(research.usage.tokenCountMethod)}</p>
      </div>
    ` : `<div class="card research-usage"><p>No LLM request was made because no relevant evidence was selected.</p></div>`;
    container.innerHTML = `
    <div class="answer-panel research-panel">
      <div class="answer-header">
        <span class="answer-title">Research answer</span>
        <span class="answer-meta">${research.metrics.cacheHit ? "Cached answer \xB7 no new provider request" : research.provider ? `Generated by ${escapeHtml(research.provider)} \xB7 ${escapeHtml(research.model || "")}` : "Evidence retrieval only"}</span>
        ${research.metrics.cacheHit ? '<button type="button" class="btn-small" id="research-refresh">Refresh from sources</button>' : ""}
      </div>
      <div class="answer-body">
        ${research.warnings.map((warning) => `<div class="evidence-warning">${escapeHtml(warning)}</div>`).join("")}
        <div class="research-answer-text">${answer}</div>
        <p class="field-hint">${research.mode === "web" ? "Live Tavily web search" : "Local index"} \xB7 query ID ${escapeHtml(research.queryId)}</p>
        ${research.metrics.cacheHit ? '<p class="field-hint">This result is cached for up to 5 minutes. Usage details below describe the original generation, not a new provider charge.</p>' : ""}
        <p class="field-hint">Intent: ${escapeHtml(research.understanding.intent)}${research.understanding.entities.length ? ` \xB7 entities: ${escapeHtml(research.understanding.entities.join(", "))}` : ""}${research.understanding.dates.length ? ` \xB7 dates: ${escapeHtml(research.understanding.dates.join(", "))}` : ""}${research.understanding.locations.length ? ` \xB7 locations: ${escapeHtml(research.understanding.locations.join(", "))}` : ""}</p>
        ${usage}
        ${charts}
        ${tables}
        ${images ? `<div class="research-images">${images}</div>` : ""}
        <div class="sources-section">
          <div class="sources-header"><span class="sources-title">Retrieved sources (${research.sources.length})</span></div>
          <div class="sources-list">${research.sources.map((source) => `
            <article class="source-card">
              <div class="source-head"><a href="${escapeHtml(source.url)}" target="_blank" rel="noopener" class="source-title">${escapeHtml(source.title)}</a><span class="result-domain">${escapeHtml(source.domain)}</span></div>
              <div class="source-meta"><span>${escapeHtml(source.provenance === "tavily" ? "Live web" : "Local index")}</span>${source.publishedDate ? `<span>\xB7 ${escapeHtml(source.publishedDate)}</span>` : ""}<span>\xB7 ${source.extracted ? "Page extracted" : "Search snippet only"}</span></div>
              <p class="source-snippet">${escapeHtml(source.snippet)}</p>
            </article>`).join("") || '<div class="empty">No sources returned.</div>'}</div>
        </div>
        ${evidence ? `<details class="card"><summary class="card-title">Selected evidence sent to the model (${research.chunks.length} chunks)</summary>${evidence}</details>` : ""}
      </div>
    </div>
  `;
    $("#research-refresh", container)?.addEventListener("click", () => {
      const input = $("#search-input");
      if (input)
        void doResearch(input, research.mode, true, research.provider || void 0);
    });
  }
  function renderSettings(container) {
    container.innerHTML = `
    <div class="card">
      <div class="card-header"><span class="card-title">Settings</span></div>
      <p>Provider credentials and model names are configured on the server in the project-root .env file. The browser never receives API keys.</p>
      <p>${serviceHealth ? `Default provider: ${escapeHtml(serviceHealth.provider)} \xB7 Tavily: ${serviceHealth.tavilyConfigured ? "configured" : "not configured"}` : "Provider status is unavailable until the backend responds."}</p>
      <div class="settings-list">
        <div class="setting-row">
          <span class="setting-name">Clear history</span>
          <button type="button" class="btn-danger" id="btn-clear-history">Clear all conversations</button>
        </div>
        <div class="setting-row">
          <span class="setting-name">Export session</span>
          <div class="setting-exports">
            <button type="button" class="btn-outline" id="btn-export-md">Export Markdown</button>
            <button type="button" class="btn-outline" id="btn-export-json">Export JSON</button>
          </div>
        </div>
      </div>
    </div>
  `;
    $("#btn-clear-history")?.addEventListener("click", () => {
      if (!confirm("Delete all saved conversations?")) return;
      conversations = [];
      activeId = null;
      saveConversations();
      render();
    });
    $("#btn-export-md")?.addEventListener("click", () => exportMarkdown());
    $("#btn-export-json")?.addEventListener("click", () => exportJson());
  }
  function exportMarkdown() {
    const c = activeId ? conversations.find((x) => x.id === activeId) : null;
    if (!c) return;
    const lines = [];
    lines.push(`# Search: ${c.query}`);
    lines.push(`Role: ${c.role}`);
    lines.push(`Latency: ${c.latencyMs} ms`);
    lines.push(`Date: ${new Date(c.timestamp).toISOString()}`);
    lines.push("");
    lines.push("## Results");
    for (const [i, r] of c.results.entries()) {
      lines.push(`### ${i + 1}. ${r.title || "(no title)"}`);
      lines.push(`- URL: ${r.url}`);
      if (r.trust != null) lines.push(`- Trust: ${r.trust}`);
      if (r.snippet || r.content) lines.push(`- ${r.snippet || r.content}`);
      lines.push("");
    }
    const blob = new Blob([lines.join("\n")], { type: "text/markdown" });
    downloadBlob(blob, `binary-engine-search-${Date.now()}.md`);
  }
  function exportJson() {
    const c = activeId ? conversations.find((x) => x.id === activeId) : null;
    if (!c) return;
    const blob = new Blob([JSON.stringify(c, null, 2)], {
      type: "application/json"
    });
    downloadBlob(blob, `binary-engine-search-${Date.now()}.json`);
  }
  function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
  async function doSearch(sourceInput) {
    const input = sourceInput ?? $("#search-input");
    if (!input) return;
    const query = input.value.trim();
    if (!query) return;
    searchDraft = query;
    const role = activeRoleValue();
    const isWelcomeSearch = input.id === "welcome-search-input";
    const button = $(
      isWelcomeSearch ? "#welcome-search-btn" : "#search-btn"
    );
    const status = $(
      isWelcomeSearch ? "#welcome-search-status" : "#chat-search-status"
    );
    lastQuery = query;
    lastResults = [];
    lastLatency = 0;
    searchError = null;
    if (button) button.disabled = true;
    if (status) {
      status.className = "search-status";
      status.textContent = "Searching\u2026";
    }
    try {
      const t0 = performance.now();
      const data = await searchService.search(query, role);
      lastLatency = Math.round(performance.now() - t0);
      lastResults = data.results;
      const conv = {
        id: `conv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        title: query.slice(0, 60),
        query,
        role,
        results: data.results,
        latencyMs: lastLatency,
        timestamp: Date.now(),
        loading: false,
        error: null
      };
      conversations.unshift(conv);
      saveConversations();
      activeId = conv.id;
      activePanel = "chat";
      searchDraft = "";
    } catch (e) {
      searchError = e instanceof Error ? e.message : String(e);
    } finally {
      if (button) button.disabled = false;
      render();
    }
  }
  async function doResearch(sourceInput, mode = "web", forceRefresh = false, providerOverride) {
    const input = sourceInput ?? $("#search-input");
    if (!input) return;
    const query = input.value.trim();
    if (!query) return;
    searchDraft = query;
    const role = activeRoleValue();
    const isWelcomeSearch = input.id === "welcome-search-input";
    const buttons = isWelcomeSearch ? $$(".research-actions button") : $$(".research-actions button");
    const status = $(
      isWelcomeSearch ? "#welcome-search-status" : "#chat-search-status"
    );
    const providerSelector = input.closest("#chat-window, #welcome-screen")?.querySelector("#research-provider");
    const selectedProvider = providerOverride || providerSelector?.value || void 0;
    searchError = null;
    buttons.forEach((button) => button.disabled = true);
    if (status) {
      status.className = "search-status";
      status.textContent = mode === "web" ? "Searching Tavily, extracting relevant pages, and generating a cited answer\u2026" : "Retrieving local evidence and generating a cited answer\u2026";
    }
    try {
      const result = await searchService.research(
        query,
        mode,
        role,
        selectedProvider,
        forceRefresh
      );
      const sourceResults = result.sources.map((source) => ({
        url: source.url,
        title: source.title,
        snippet: source.snippet,
        date: source.publishedDate,
        trust: source.score
      }));
      const latency = result.usage?.latencyMs || 0;
      const conversation = {
        id: `conv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        title: query.slice(0, 60),
        query,
        role,
        results: sourceResults,
        latencyMs: latency,
        timestamp: Date.now(),
        loading: false,
        error: null,
        research: result
      };
      conversations.unshift(conversation);
      saveConversations();
      activeId = conversation.id;
      activePanel = "chat";
      lastQuery = query;
      lastResults = sourceResults;
      lastLatency = latency;
      searchDraft = "";
    } catch (error) {
      searchError = error instanceof Error ? error.message : String(error);
    } finally {
      buttons.forEach((button) => button.disabled = false);
      render();
    }
  }
  function wireChatSearch(container) {
    const input = $(
      "#search-input",
      container
    );
    const btn = $("#search-btn", container);
    const provider = $("#research-provider", container);
    if (provider) provider.innerHTML = providerOptions();
    if (input) {
      input.addEventListener("input", () => {
        searchDraft = input.value;
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          void doSearch(input);
        }
      });
    }
    if (btn) btn.addEventListener("click", () => void doSearch(input ?? void 0));
    $$(".research-actions [data-research-mode]", container).forEach((button) => {
      button.addEventListener("click", () => {
        void doResearch(
          input ?? void 0,
          button.getAttribute("data-research-mode")
        );
      });
    });
  }
  function renderChat(container) {
    const c = activeId ? conversations.find((x) => x.id === activeId) : null;
    if (!c) {
      container.innerHTML = `
      <div class="new-chat">
        <div class="welcome-badge">New search</div>
        <h2>Ask a question</h2>
        <p class="welcome-sub">Search the index or generate a cited answer from live web evidence.</p>
        <div class="chat-input-inner">
          <textarea id="search-input" class="field-input" rows="3" placeholder="Ask a detailed question..." aria-label="Search query">${searchError ? escapeHtml(searchDraft) : ""}</textarea>
        </div>
        <label class="field-label" for="research-provider">LLM provider</label>
        <select id="research-provider" class="field-input research-provider">${providerOptions()}</select>
        <div class="research-actions">
          <button type="button" class="btn-outline" id="search-btn">Search local index</button>
          <button type="button" class="btn-primary" data-research-mode="web">Research live web</button>
          <button type="button" class="btn-outline" data-research-mode="local-index">Research local index</button>
        </div>
        <div id="chat-search-status" class="search-status" aria-live="polite">${searchError ? `Search failed: ${escapeHtml(searchError)}` : ""}</div>
      </div>
    `;
      wireChatSearch(container);
      return;
    }
    if (c.research) {
      container.innerHTML = `
      <div class="chat-scroll">
        <div class="chat-header">
          <h2>Research: "${escapeHtml(c.query)}"</h2>
          <p class="chat-meta">Role: ${escapeHtml(c.role)} \xB7 ${c.research.sources.length} sources \xB7 ${c.research.metrics.selectedChunks} evidence chunks sent</p>
        </div>
        <div id="chat-search-status" class="search-status" aria-live="polite">${searchError ? `Research failed: ${escapeHtml(searchError)}` : ""}</div>
        <div id="research-answer-panel"></div>
      </div>
      <div class="chat-input-wrap">
        <div class="chat-input-inner">
          <textarea id="search-input" class="field-input" rows="3" placeholder="Ask a detailed question..." aria-label="Research query">${escapeHtml(searchError && searchDraft ? searchDraft : c.query)}</textarea>
        </div>
        <label class="field-label" for="research-provider">LLM provider</label>
        <select id="research-provider" class="field-input research-provider">${providerOptions()}</select>
        <div class="research-actions">
          <button type="button" class="btn-outline" id="search-btn">Search local index</button>
          <button type="button" class="btn-primary" data-research-mode="web">Research live web</button>
          <button type="button" class="btn-outline" data-research-mode="local-index">Research local index</button>
        </div>
      </div>
      <div class="chat-hint">Enter to search \xB7 Shift+Enter for a new line</div>
    `;
      const answer = $("#research-answer-panel", container);
      if (answer) renderResearchAnswer(answer, c.research);
      wireChatSearch(container);
      return;
    }
    container.innerHTML = `
    <div class="chat-scroll">
      <div class="chat-header">
        <h2>Results for "${escapeHtml(c.query)}"</h2>
        <p class="chat-meta">Role: ${escapeHtml(c.role)} \xB7 ${c.latencyMs} ms \xB7 ${c.results.length} result${c.results.length === 1 ? "" : "s"}</p>
      </div>

      <div id="chat-search-status" class="search-status" aria-live="polite">${searchError ? `Search failed: ${escapeHtml(searchError)}` : ""}</div>
      <div class="agent-activity-placeholder" id="agent-activity"></div>

      <div id="answer-panel"></div>

      <div class="results-grid">
        ${c.results.map(
      (r, i) => `
          <div class="result-card-wrapper">
            ${/* inline card rendered */
      ""}
          </div>
        `
    ).join("") || `<div class="empty">No results returned.</div>`}
      </div>

      <div id="efficiency-panel"></div>
    </div>

    <div class="chat-input-wrap">
      <div class="chat-input-inner">
        <textarea id="search-input" class="field-input" rows="2" placeholder="Ask a question..." aria-label="Search query">${escapeHtml(searchError && searchDraft ? searchDraft : c.query)}</textarea>
        <button type="button" class="btn-primary" id="search-btn">Search</button>
      </div>
    </div>

    <div class="chat-hint">Enter to search \xB7 Shift+Enter new line \xB7 Ctrl+K new search</div>
  `;
    setTimeout(() => {
      const wrappers = $$(".result-card-wrapper", container);
      c.results.forEach((r, i) => {
        const wrapper = wrappers[i];
        if (wrapper) renderResultCard(wrapper, r, i);
      });
      const act = $("#agent-activity");
      if (act) renderAgentActivity(act, "done", "Completed");
      const answer = $("#answer-panel");
      if (answer) renderAnswerPanel(answer, c.results, c.query);
      const eff = $("#efficiency-panel");
      if (eff) renderEfficiency(eff);
    }, 0);
    wireChatSearch(container);
    $$(".btn-copy-url", container).forEach((el) => {
      el.addEventListener("click", () => {
        const url = el.getAttribute("data-url");
        navigator.clipboard.writeText(url);
      });
    });
  }
  function render() {
    const history = $("#conversation-list");
    const analytics = $("#analytics-panel");
    const settings = $("#settings-panel");
    if (history) renderConversationList(history);
    if (analytics) {
      renderAnalytics(analytics);
      analytics.style.display = activePanel === "analytics" ? "block" : "none";
    }
    if (settings) {
      renderSettings(settings);
      settings.style.display = activePanel === "settings" ? "block" : "none";
    }
    const welcome = $("#welcome-screen");
    const chat = $("#chat-window");
    const panelHeader = $("#panel-header");
    if (welcome) {
      welcome.style.display = activePanel === null ? "block" : "none";
      if (activePanel === null) renderWelcome(welcome);
    }
    if (chat) {
      chat.style.display = activePanel === "chat" ? "block" : "none";
      if (activePanel === "chat") renderChat(chat);
    }
    if (panelHeader) {
      if (activePanel === "chat") {
        panelHeader.innerHTML = `
        <button type="button" class="btn-icon" id="btn-back-list" title="Back to history">\u2190</button>
        <span class="panel-title">${escapeHtml(lastQuery || "Search")}</span>
        <span class="panel-chip">${escapeHtml(currentRole)}</span>
      `;
        $("#btn-back-list")?.addEventListener("click", () => {
          activePanel = null;
          render();
        });
      } else if (activePanel === "analytics" || activePanel === "settings") {
        panelHeader.innerHTML = `
        <button type="button" class="btn-icon" id="btn-back-list" title="Back">\u2190</button>
        <span class="panel-title">${escapeHtml(activePanel === "analytics" ? "Analytics" : "Settings")}</span>
      `;
        $("#btn-back-list")?.addEventListener("click", () => {
          activePanel = null;
          render();
        });
      } else {
        panelHeader.innerHTML = "";
      }
    }
  }
  function renderSidebar() {
    const sidebar = $("#sidebar");
    if (!sidebar) return;
    sidebar.innerHTML = `
    <div class="sidebar-brand">
      <span class="brand-mark">B</span>
      <span class="brand-name">Binary Engine Search</span>
    </div>
    <nav class="sidebar-nav">
      <button type="button" class="nav-item ${activePanel === null ? "nav-active" : ""}" data-panel="null" title="Home">
        <span class="nav-icon">\u2302</span><span class="nav-label">Home</span>
      </button>
      <button type="button" class="nav-item ${activePanel === "chat" ? "nav-active" : ""}" data-panel="chat" title="Chat">
        <span class="nav-icon">\u{1F4AC}</span><span class="nav-label">Chat</span>
      </button>
      <button type="button" class="nav-item ${activePanel === "analytics" ? "nav-active" : ""}" data-panel="analytics" title="Analytics">
        <span class="nav-icon">\u{1F4CA}</span><span class="nav-label">Analytics</span>
      </button>
      <button type="button" class="nav-item ${activePanel === "settings" ? "nav-active" : ""}" data-panel="settings" title="Settings">
        <span class="nav-icon">\u2699</span><span class="nav-label">Settings</span>
      </button>
    </nav>
    <div class="sidebar-spacer"></div>
    <div class="sidebar-footer">
      <div class="sidebar-user">
        <span class="sidebar-user-name">User</span>
        <button type="button" class="btn-icon" id="btn-toggle-sidebar" title="Collapse sidebar">\u2039</button>
      </div>
    </div>
  `;
    $$(".nav-item", sidebar).forEach((el) => {
      el.addEventListener("click", () => {
        const panel = el.getAttribute("data-panel");
        activePanel = panel === "null" ? null : panel;
        if (window.innerWidth < 768) {
          sidebar.classList.remove("open");
        }
        render();
      });
    });
    $("#btn-toggle-sidebar")?.addEventListener("click", () => {
      sidebar.classList.toggle("open");
    });
  }
  function init() {
    app.innerHTML = `
    <header class="top-header">
      <button type="button" class="btn-icon" id="btn-menu" title="Menu">\u2630</button>
      <div class="header-brand">
        <span class="brand-mark">B</span>
        <span class="brand-name">Binary Engine Search</span>
      </div>
      <div class="header-status">
        <span class="status-dot status-ok"></span>
        <span class="status-text">Backend connected</span>
      </div>
    </header>

    <div class="shell">
      <aside id="sidebar" class="sidebar"></aside>
      <div class="shell-body">
        <div id="panel-header" class="panel-header"></div>
        <div id="app-body" class="app-body"></div>
      </div>
    </div>
  `;
    renderSidebar();
    const body = $("#app-body");
    if (!body) return;
    body.innerHTML = `
    <div id="welcome-screen" class="welcome-screen"></div>
    <div id="chat-window" class="chat-window"></div>
    <div id="analytics-panel" class="panel"></div>
    <div id="settings-panel" class="panel"></div>
  `;
    render();
    void searchService.health().then((health) => {
      serviceHealth = health;
      serviceHealthError = null;
      $$(".research-provider").forEach((select) => {
        ;
        select.innerHTML = providerOptions();
      });
      const status = $("#service-health-status");
      if (status)
        status.textContent = `${health.tavilyConfigured ? "Tavily is configured." : "Tavily is not configured."} ${health.localIndexAvailable ? "A local index is available." : "No local index is configured."}`;
    }).catch((error) => {
      serviceHealthError = error instanceof Error ? error.message : String(error);
      const status = $("#service-health-status");
      if (status) status.textContent = serviceHealthError;
    });
    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        const input = $("#search-input");
        if (input) {
          input.value = "";
          input.focus();
          activePanel = "chat";
          activeId = null;
          render();
        }
      }
    });
    $("#btn-menu")?.addEventListener("click", () => {
      const sidebar = $("#sidebar");
      if (sidebar) sidebar.classList.toggle("open");
    });
  }
  init();
})();
