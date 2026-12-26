import type {
  Conversation,
  SearchResult,
  EfficiencyMetrics,
  RoleOption,
} from './types.ts'
import {
  ROLES,
  DEFAULT_ROLE,
  STORAGE_KEY,
  MAX_HISTORY,
  BASELINE_CONTEXT_TOKENS,
  PRICE_PER_1K_TOKENS_USD,
  ROLE_COMPARE_ROLES,
} from './config.ts'
import { searchService } from './service.ts'
import {
  estimateTokensFromResults,
  formatTokens,
} from './tokens.ts'

// ---------- DOM ----------

const $ = <T extends HTMLElement>(sel: string, root: HTMLElement | Document = document): T | null =>
  root.querySelector(sel)
const $$ = <T extends HTMLElement>(sel: string, root: HTMLElement | Document = document): T[] =>
  Array.from(root.querySelectorAll(sel))

const app = $('#app') as HTMLElement

// ---------- State ----------

type PanelId = 'chat' | 'analytics' | 'settings' | null

let conversations: Conversation[] = loadConversations()
let activeId: string | null =
  conversations.length > 0 ? conversations[0].id : null
let currentRole = DEFAULT_ROLE
let customRoleValue = ''
let activePanel: PanelId = null
let lastQuery = ''
let lastResults: SearchResult[] = []
let lastLatency = 0

// ---------- Storage ----------

function loadConversations(): Conversation[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) return parsed as Conversation[]
  } catch {}
  return []
}

function saveConversations(): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(conversations.slice(0, MAX_HISTORY)),
    )
  } catch {}
}

// ---------- Helpers ----------

function escapeHtml(s: string): string {
  const div = document.createElement('div')
  div.textContent = s
  return div.innerHTML
}

function domainFromUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })
}

function activeRoleValue(): string {
  if (currentRole === 'custom') return customRoleValue.trim() || 'custom'
  return currentRole
}

// ---------- Efficiency metrics ----------

function computeMetrics(query: string, results: SearchResult[]): EfficiencyMetrics {
  const resultsEst = estimateTokensFromResults(results)
  const baseline = BASELINE_CONTEXT_TOKENS
  const actualRetrieved = resultsEst.tokens
  const avoided = Math.max(0, baseline - actualRetrieved)
  const reductionPercent =
    baseline > 0 ? Math.round((avoided / baseline) * 100) : 0
  const costAvoided = (avoided / 1000) * PRICE_PER_1K_TOKENS_USD

  return {
    queryLength: query.length,
    resultCount: results.length,
    estimatedRetrievedTokens: actualRetrieved,
    baselineTokens: baseline,
    estimatedAvoidedTokens: avoided,
    reductionPercent,
    actualLlmCalls: 0,
    actualSearchRequests: 1,
    llmCallsAvoided: 0,
    estimatedCostAvoidedUsd: costAvoided,
    pricePer1kTokensUsd: PRICE_PER_1K_TOKENS_USD,
    tokensAvoidedPerSearch: avoided,
  }
}

function metricTooltips(): Record<string, string> {
  return {
    estimatedRetrievedTokens:
      'Estimated tokens of retrieved results (title + snippet + content + URL), using ~4 chars per token. Labelled approximate; not measured by backend.',
    baselineTokens:
      'Configurable baseline: tokens of full-index context that a traditional approach would send to an LLM. Set via BASELINE_CONTEXT_TOKENS in config.ts.',
    estimatedAvoidedTokens:
      'Baseline minus estimated retrieved tokens. Estimated saving from retrieving only relevant evidence instead of the full index.',
    reductionPercent:
      'Estimated avoided tokens divided by baseline, as a percentage.',
    actualLlmCalls:
      'Actual LLM API calls made by the engine. This engine does not call an LLM, so this is 0.',
    actualSearchRequests:
      'Actual /find requests made to the backend for this search.',
    llmCallsAvoided:
      'LLM calls avoided versus the baseline traditional approach. Estimated, not measured.',
    estimatedCostAvoidedUsd:
      'Estimated cost avoided = avoided tokens / 1000 × price per 1K tokens (configurable).',
  }
}

// ---------- Rendering ----------

function renderRoleSelector(container: HTMLElement): void {
  const showCustom = currentRole === 'custom'
  const optionsHtml = ROLES.map((r) => {
    const active = currentRole === r.value
    return `
      <button type="button" class="chip ${active ? 'chip-active' : ''}" role="option" aria-pressed="${active}" data-role="${escapeHtml(r.value)}">
        ${escapeHtml(r.label)}
        ${active ? '<span class="chip-check">✓</span>' : ''}
      </button>
    `
  }).join('')

  const customInput = showCustom
    ? `<div class="custom-role-box">
        <label class="field-label">Custom role</label>
        <input type="text" id="custom-role-input" class="field-input" value="${escapeHtml(customRoleValue)}" placeholder="e.g. Policy analyst" />
        <p class="field-hint">Sent to the backend as the role field.</p>
      </div>`
    : ''

  container.innerHTML = `
    <div class="card">
      <div class="card-header"><span class="card-title">Search role</span></div>
      <div class="role-grid">${optionsHtml}</div>
      ${customInput}
    </div>
  `

  $$('.chip', container).forEach((el) => {
    el.addEventListener('click', () => {
      const role = el.getAttribute('data-role')!
      currentRole = role
      if (role !== 'custom') customRoleValue = ''
      render()
    })
  })

  const input = $('#custom-role-input') as HTMLInputElement | null
  if (input) {
    input.addEventListener('input', () => {
      customRoleValue = input.value
      currentRole = 'custom'
    })
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        doSearch()
      }
    })
  }
}

function renderConversationList(container: HTMLElement): void {
  const items = conversations
    .slice()
    .sort((a, b) => b.timestamp - a.timestamp)
    .map((c) => {
      const active = c.id === activeId
      return `
        <div class="conv-item ${active ? 'conv-active' : ''}" data-id="${escapeHtml(c.id)}">
          <div class="conv-title">${escapeHtml(c.title || c.query)}</div>
          <div class="conv-meta">${escapeHtml(c.role)} • ${formatTime(c.timestamp)}</div>
          <button type="button" class="conv-delete" title="Delete" aria-label="Delete conversation" data-id="${escapeHtml(c.id)}">×</button>
        </div>
      `
    }).join('')

  container.innerHTML = `
    <div class="history-header">
      <span class="section-title">History</span>
      <button type="button" class="btn-icon" id="new-chat-btn" title="New chat">+</button>
    </div>
    <div class="history-list">${items.length ? items : '<div class="empty">No conversations yet.</div>'}</div>
  `

  $$('.conv-item', container).forEach((el) => {
    el.addEventListener('click', (e) => {
      if ((e.target as Element).closest('.conv-delete')) return
      const id = el.getAttribute('data-id')!
      openConversation(id)
    })
  })

  $$('.conv-delete', container).forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation()
      const id = el.getAttribute('data-id')!
      deleteConversation(id)
    })
  })

  $('#new-chat-btn')?.addEventListener('click', () => {
    activeId = null
    customRoleValue = ''
    currentRole = DEFAULT_ROLE
    activePanel = null
    render()
  })
}

function openConversation(id: string): void {
  const c = conversations.find((x) => x.id === id)
  if (!c) return
  activeId = id
  currentRole = c.role
  customRoleValue = c.role === 'custom' ? c.query : ''
  lastQuery = c.query
  lastResults = c.results
  lastLatency = c.latencyMs
  activePanel = 'chat'
  render()
}

function deleteConversation(id: string): void {
  if (activeId === id) activeId = null
  conversations = conversations.filter((x) => x.id !== id)
  saveConversations()
  render()
}

function renderAnalytics(container: HTMLElement): void {
  const totalSearches = conversations.length
  const totalResults = conversations.reduce((sum, c) => sum + c.results.length, 0)
  const avgLatency = totalSearches > 0
    ? Math.round(
        conversations.reduce((sum, c) => sum + c.latencyMs, 0) /
          totalSearches,
      )
    : 0
  const totalRetrievedTokens = conversations.reduce((sum, c) => {
    return sum + estimateTokensFromResults(c.results).tokens
  }, 0)
  const totalAvoided = Math.max(
    0,
    BASELINE_CONTEXT_TOKENS * totalSearches - totalRetrievedTokens,
  )

  const roleCounts: Record<string, number> = {}
  for (const c of conversations) {
    roleCounts[c.role] = (roleCounts[c.role] || 0) + 1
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
        <div class="metric-label">Avg search latency</div>
      </div>
      <div class="metric-card">
        <div class="metric-value">${formatTokens(totalAvoided)}</div>
        <div class="metric-label">Est. tokens avoided (session)</div>
      </div>
      <div class="metric-card">
        <div class="metric-value">0</div>
        <div class="metric-label">Actual LLM API calls</div>
        <div class="metric-sub">Engine makes no LLM calls</div>
      </div>
    </div>

    <div class="card">
      <div class="card-header"><span class="card-title">Role distribution</span></div>
      <div class="role-distribution">
        ${Object.entries(roleCounts)
          .map(([role, count]) => {
            const pct =
              totalSearches > 0 ? Math.round((count / totalSearches) * 100) : 0
            const label =
              ROLES.find((r) => r.value === role)?.label || role
            return `
              <div class="role-dist-item">
                <span class="role-dist-name">${escapeHtml(label)}</span>
                <div class="role-dist-bar"><div class="role-dist-fill" style="width:${pct}%"></div></div>
                <span class="role-dist-pct">${count} (${pct}%)</span>
              </div>
            `
          })
          .join('') || '<div class="empty">No searches yet.</div>'}
      </div>
    </div>

    <div class="card">
      <div class="card-header"><span class="card-title">Recent searches</span></div>
      <div class="search-list">
        ${conversations
          .slice()
          .sort((a, b) => b.timestamp - a.timestamp)
          .slice(0, 10)
          .map(
            (c) => `
          <div class="search-item" data-id="${escapeHtml(c.id)}">
            <div class="search-title">${escapeHtml(c.query)}</div>
            <div class="search-meta">${escapeHtml(c.role)} • ${c.results.length} results • ${formatTime(c.timestamp)}</div>
          </div>
        `,
          )
          .join('') || '<div class="empty">No searches yet.</div>'}
      </div>
    </div>
  `

  $$('.search-item', container).forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.getAttribute('data-id')!
      openConversation(id)
      const sidebar = $('#sidebar') as HTMLElement | null
      if (sidebar) sidebar.classList.remove('open')
      if (window.innerWidth < 768) {
        const chatPanel = $('#chat-panel') as HTMLElement | null
        if (chatPanel) chatPanel.classList.remove('show-panel')
      }
    })
  })
}

function renderWelcome(container: HTMLElement): void {
  const examples = [
    'What is the Cloudflare Workers paid plan?',
    'Compare the technical limits of Cloudflare Workers.',
    'Explain the security model of Cloudflare Workers.',
    'What are the pricing differences between these services?',
  ]
  container.innerHTML = `
    <div class="welcome">
      <div class="welcome-badge">Binary Engine Search</div>
      <h1>Search smarter.<br /><span class="welcome-emphasis">Process less.</span></h1>
      <p class="welcome-sub">Role-aware retrieval over your index. Evidence presented with source citations and efficiency metrics.</p>

      <div class="example-grid">
        ${examples
          .map(
            (q) => `
          <button type="button" class="example-chip" data-query="${escapeHtml(q)}">${escapeHtml(q)}</button>
        `,
          )
          .join('')}
      </div>

      <div class="welcome-hint">Press Ctrl+K to start a new search. Enter to submit.</div>
    </div>
  `

  $$('.example-chip', container).forEach((el) => {
    el.addEventListener('click', () => {
      const q = el.getAttribute('data-query')!
      const input = $('#search-input') as HTMLInputElement | null
      if (input) input.value = q
      activePanel = 'chat'
      activeId = null
      render()
      setTimeout(() => {
        doSearch()
      }, 50)
    })
  })
}

function renderAgentActivity(
  container: HTMLElement,
  stage: string,
  detail: string,
): void {
  const stages: Array<{ key: string; label: string; real: boolean }> = [
    { key: 'understanding', label: 'Understanding query', real: true },
    { key: 'role', label: 'Applying role context', real: true },
    { key: 'searching', label: 'Searching indexed documents', real: true },
    { key: 'ranking', label: 'Ranking evidence', real: true },
    { key: 'presenting', label: 'Preparing response', real: true },
    { key: 'done', label: 'Completed', real: true },
  ]

  let html =
    '<div class="card"><div class="card-header"><span class="card-title">Agent activity</span></div><div class="activity-list">'
  for (const s of stages) {
    const active = stage === s.key
    const done =
      stage === 'done' &&
      (s.key === 'ranking' || s.key === 'presenting' || s.key === 'done')
    const cls = active
      ? 'activity-active'
      : done
        ? 'activity-done'
        : 'activity-pending'
    const indicator = realStage(s.key)
      ? '<span class="activity-real">●</span>'
      : '<span class="activity-ui">○</span>'
    html += `
      <div class="activity-item ${cls}">
        <span class="activity-dot">${indicator}</span>
        <div class="activity-text"><strong>${escapeHtml(s.label)}</strong>${active ? `<span class="activity-detail"> — ${escapeHtml(detail)}</span>` : ''}</div>
      </div>
    `
  }
  html += '<div class="activity-legend"><span class="activity-legend-real">●</span> backend operation &nbsp; <span class="activity-legend-ui">○</span> UI stage</div></div></div>'
  container.innerHTML = html
}

function realStage(key: string): boolean {
  return key === 'searching' || key === 'ranking'
}

function renderResultCard(
  container: HTMLElement,
  r: SearchResult,
  idx: number,
): void {
  const title = r.title || '(no title)'
  const snippet = r.snippet || r.content || ''
  const domain = r.url ? domainFromUrl(r.url) : ''
  const why = r.why ? ` <span class="result-why">${escapeHtml(r.why)}</span>` : ''

  container.innerHTML = `
    <div class="result-card" data-idx="${idx}">
      <div class="result-head">
        <span class="result-num">${idx + 1}</span>
        <a href="${escapeHtml(r.url)}" target="_blank" rel="noopener" class="result-title">${escapeHtml(title)}</a>${why}
      </div>
      <div class="result-meta">
        <span class="result-domain">${escapeHtml(domain)}</span>
        ${r.trust != null ? `<span class="result-trust">· trust ${r.trust}</span>` : ''}
      </div>
      <div class="result-snippet">${escapeHtml(snippet)}</div>
      <div class="result-actions">
        <a href="${escapeHtml(r.url)}" target="_blank" rel="noopener" class="btn-small">Open source</a>
        <button type="button" class="btn-small btn-copy-url" data-url="${escapeHtml(r.url)}">Copy link</button>
      </div>
    </div>
  `

  $$('.btn-copy-url', container).forEach((btn) => {
    btn.addEventListener('click', () => {
      const url = btn.getAttribute('data-url')!
      navigator.clipboard.writeText(url)
    })
  })
}

function renderAnswerPanel(
  container: HTMLElement,
  results: SearchResult[],
  query: string,
): void {
  const sourcesSection = results.length
    ? `<div class="sources-section">
        <div class="sources-header">
          <span class="sources-title">Sources used (${results.length})</span>
          <button type="button" class="btn-small" id="sources-toggle">Collapse all</button>
        </div>
        <div class="sources-list">
          ${results
            .map(
              (r, i) => `
            <div class="source-card" data-idx="${i}">
              <div class="source-head">
                <a href="${escapeHtml(r.url)}" target="_blank" rel="noopener" class="source-title">${escapeHtml(r.title || '(no title)')}</a>
                <button type="button" class="source-toggle" aria-expanded="true">Expand</button>
              </div>
              <div class="source-meta">
                <span class="source-domain">${escapeHtml(domainFromUrl(r.url))}</span>
                ${r.trust != null ? `<span class="source-trust">trust ${r.trust}</span>` : ''}
              </div>
              <div class="source-content">
                <div class="source-snippet">${escapeHtml(r.snippet || r.content || '')}</div>
                <div class="source-actions">
                  <a href="${escapeHtml(r.url)}" target="_blank" rel="noopener" class="btn-small">Open</a>
                  <button type="button" class="btn-small btn-copy-url" data-url="${escapeHtml(r.url)}">Copy URL</button>
                </div>
              </div>
            </div>
          `,
            )
            .join('')}
        </div>
      </div>`
    : `<div class="empty">No sources returned.</div>`

  container.innerHTML = `
    <div class="answer-panel">
      <div class="answer-header">
        <span class="answer-title">Answer</span>
        <span class="answer-meta">${results.length} result${results.length === 1 ? '' : 's'} retrieved</span>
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
  `

  $$('.source-toggle', container).forEach((btn) => {
    btn.addEventListener('click', (e) => {
      const card = (e.target as HTMLElement).closest('.source-card')
      if (!card) return
      const content = card.querySelector('.source-content') as HTMLElement | null
      const expanded = btn.getAttribute('aria-expanded') === 'true'
      if (content) content.style.display = expanded ? 'none' : 'block'
      btn.setAttribute('aria-expanded', String(!expanded))
      btn.textContent = !expanded ? 'Collapse' : 'Expand'
    })
  })

  $$('.btn-copy-url', container).forEach((btn) => {
    btn.addEventListener('click', () => {
      const url = btn.getAttribute('data-url')!
      navigator.clipboard.writeText(url)
    })
  })

  $('#sources-toggle')?.addEventListener('click', () => {
    const toggle = $('#sources-toggle') as HTMLElement | null
    if (!toggle) return
    const collapsing = toggle.textContent === 'Collapse all'
    $$('.source-content', container).forEach((c) => {
      ;(c as HTMLElement).style.display = collapsing ? 'none' : 'block'
    })
    $$('.source-toggle', container).forEach((t) => {
      t.setAttribute('aria-expanded', String(!collapsing))
      t.textContent = !collapsing ? 'Collapse' : 'Expand'
    })
    toggle.textContent = collapsing ? 'Expand all' : 'Collapse all'
  })

  $('#btn-copy-answer')?.addEventListener('click', () => {
    const text = results
      .map((r, i) => {
        return `${i + 1}. ${r.title || '(no title)'}\n${r.url}\n${r.snippet || r.content || ''}\n`
      })
      .join('\n')
    navigator.clipboard.writeText(`Search: ${query}\n\n${text}`)
  })

  $('#btn-search-again')?.addEventListener('click', () => {
    const input = $('#search-input') as HTMLInputElement | null
    if (input) input.focus()
  })
}

function renderEfficiency(
  container: HTMLElement,
  metrics: EfficiencyMetrics,
): void {
  const tooltips = metricTooltips()
  const beWidth = Math.min(
    100,
    Math.round((metrics.estimatedRetrievedTokens / metrics.baselineTokens) * 100),
  )
  container.innerHTML = `
    <div class="card">
      <div class="card-header"><span class="card-title">Efficiency metrics</span><span class="efficiency-sub">This session — estimates labelled</span></div>
      <div class="metrics-grid">
        <div class="metric-card">
          <div class="metric-value">${metrics.estimatedRetrievedTokens}</div>
          <div class="metric-label">Est. retrieved tokens</div>
          <div class="metric-hint" title="${escapeHtml(tooltips.estimatedRetrievedTokens)}">info</div>
        </div>
        <div class="metric-card">
          <div class="metric-value">${formatTokens(metrics.baselineTokens)}</div>
          <div class="metric-label">Baseline context tokens</div>
          <div class="metric-hint" title="${escapeHtml(tooltips.baselineTokens)}">info</div>
        </div>
        <div class="metric-card">
          <div class="metric-value">${formatTokens(metrics.estimatedAvoidedTokens)}</div>
          <div class="metric-label">Est. tokens avoided</div>
          <div class="metric-hint" title="${escapeHtml(tooltips.estimatedAvoidedTokens)}">info</div>
        </div>
        <div class="metric-card">
          <div class="metric-value">${metrics.reductionPercent}%</div>
          <div class="metric-label">Est. reduction</div>
          <div class="metric-hint" title="${escapeHtml(tooltips.reductionPercent)}">info</div>
        </div>
      </div>

      <div class="metrics-grid">
        <div class="metric-card">
          <div class="metric-value">${metrics.actualLlmCalls}</div>
          <div class="metric-label">Actual LLM API calls</div>
          <div class="metric-hint" title="${escapeHtml(tooltips.actualLlmCalls)}">info</div>
        </div>
        <div class="metric-card">
          <div class="metric-value">${metrics.actualSearchRequests}</div>
          <div class="metric-label">Actual search requests</div>
          <div class="metric-hint" title="${escapeHtml(tooltips.actualSearchRequests)}">info</div>
        </div>
        <div class="metric-card">
          <div class="metric-value">${metrics.llmCallsAvoided}</div>
          <div class="metric-label">LLM calls avoided (est.)</div>
          <div class="metric-hint" title="${escapeHtml(tooltips.llmCallsAvoided)}">info</div>
        </div>
        <div class="metric-card">
          <div class="metric-value">$${metrics.estimatedCostAvoidedUsd.toFixed(4)}</div>
          <div class="metric-label">Est. cost avoided (USD)</div>
          <div class="metric-hint" title="${escapeHtml(tooltips.estimatedCostAvoidedUsd)}">info</div>
        </div>
      </div>

      <div class="efficiency-comparison">
        <div class="efficiency-compare-title">Efficiency comparison</div>
        <div class="compare-bars">
          <div class="compare-bar">
            <div class="compare-label">Traditional approach</div>
            <div class="compare-bar-track"><div class="compare-bar-fill compare-bar-fill-trad" style="width:100%"></div></div>
            <div class="compare-value">${formatTokens(metrics.baselineTokens)} tokens</div>
            <div class="compare-note">Full index sent to LLM</div>
          </div>
          <div class="compare-bar">
            <div class="compare-label">Binary Engine</div>
            <div class="compare-bar-track"><div class="compare-bar-fill compare-bar-fill-be" style="width:${beWidth}%"></div></div>
            <div class="compare-value">${formatTokens(metrics.estimatedRetrievedTokens)} tokens</div>
            <div class="compare-note">Retrieved evidence only</div>
          </div>
        </div>
      </div>

      <div class="efficiency-notes">
        <p><strong>How estimates are calculated.</strong> Token counts use ~4 characters per token (character-based estimate, approximate). Baseline is the configured full-index context size (${formatTokens(BASELINE_CONTEXT_TOKENS)} tokens). Retrieved tokens are estimated from result titles, snippets, content, and URLs. Avoided = baseline − retrieved. The engine makes no LLM calls, so actual LLM API calls = 0 and cost avoided is an estimate based on ${formatTokens(metrics.baselineTokens)} baseline tokens at $${PRICE_PER_1K_TOKENS_USD} per 1K tokens.</p>
        <p><strong>Not measured by backend:</strong> latency, token counts, LLM calls, and cost figures are frontend estimates labelled as such. The backend returns search results only.</p>
      </div>
    </div>
  `
}

function renderRoleComparison(container: HTMLElement): void {
  container.innerHTML = `
    <div class="card">
      <div class="card-header"><span class="card-title">Compare roles</span></div>
      <p class="compare-intro">Run the same query across Finance, Engineering, and Security roles to see how role context changes retrieval.</p>
      <div class="compare-input">
        <input type="text" id="compare-query" class="field-input" placeholder="Enter a query..." />
        <button type="button" class="btn-primary" id="btn-compare-run">Compare roles</button>
      </div>
      <div id="compare-results"></div>
    </div>
  `

  $('#btn-compare-run')?.addEventListener('click', async () => {
    const input = $('#compare-query') as HTMLInputElement | null
    const q = input?.value.trim()
    if (!q) return
    const out = $('#compare-results') as HTMLElement | null
    if (!out) return
    out.innerHTML = '<div class="compare-loading">Running across roles...</div>'

    const results: Array<{
      role: string
      data: SearchResult[]
      latency: number
      error: string | null
    }> = []

    for (const role of ROLE_COMPARE_ROLES) {
      try {
        const t0 = performance.now()
        const data = await searchService.search(q, role)
        results.push({
          role,
          data: data.results,
          latency: Math.round(performance.now() - t0),
          error: null,
        })
      } catch (e) {
        results.push({
          role,
          data: [],
          latency: 0,
          error: e instanceof Error ? e.message : String(e),
        })
      }
    }

    out.innerHTML = `
      <div class="compare-grid">
        ${results
          .map(
            (r) => `
          <div class="compare-card">
            <div class="compare-role">${escapeHtml(r.role)}</div>
            ${r.error
              ? `<div class="compare-error">${escapeHtml(r.error)}</div>`
              : `
              <div class="compare-count">${r.data.length} results</div>
              <div class="compare-latency">${r.latency} ms</div>
              <div class="compare-sources">
                ${r.data
                  .slice(0, 3)
                  .map(
                    (s) => `
                  <div class="compare-source">
                    <a href="${escapeHtml(s.url)}" target="_blank" rel="noopener">${escapeHtml(s.title || '(no title)')}</a>
                    <span class="compare-domain">${escapeHtml(domainFromUrl(s.url))}</span>
                  </div>
                `,
                  )
                  .join('') || '<span class="empty">none</span>'}
              </div>
            `}
          </div>
        `,
          )
          .join('')}
      </div>
    `
  })
}

function renderSettings(container: HTMLElement): void {
  container.innerHTML = `
    <div class="card">
      <div class="card-header"><span class="card-title">Settings</span></div>
      <div class="settings-list">
        <div class="setting-row">
          <span class="setting-name">Baseline context tokens</span>
          <input type="number" id="setting-baseline" class="field-input" value="${BASELINE_CONTEXT_TOKENS}" />
          <span class="setting-desc">Tokens a traditional full-index approach would send. Used for savings estimates.</span>
        </div>
        <div class="setting-row">
          <span class="setting-name">Price per 1K tokens (USD)</span>
          <input type="number" id="setting-price" class="field-input" step="0.0001" value="${PRICE_PER_1K_TOKENS_USD}" />
          <span class="setting-desc">Used for estimated cost avoided.</span>
        </div>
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
  `

  $('#btn-clear-history')?.addEventListener('click', () => {
    if (!confirm('Delete all saved conversations?')) return
    conversations = []
    activeId = null
    saveConversations()
    render()
  })

  $('#btn-export-md')?.addEventListener('click', () => exportMarkdown())
  $('#btn-export-json')?.addEventListener('click', () => exportJson())
}

function exportMarkdown(): void {
  const c = activeId ? conversations.find((x) => x.id === activeId) : null
  if (!c) return
  const lines: string[] = []
  lines.push(`# Search: ${c.query}`)
  lines.push(`Role: ${c.role}`)
  lines.push(`Latency: ${c.latencyMs} ms`)
  lines.push(`Date: ${new Date(c.timestamp).toISOString()}`)
  lines.push('')
  lines.push('## Results')
  for (const [i, r] of c.results.entries()) {
    lines.push(`### ${i + 1}. ${r.title || '(no title)'}`)
    lines.push(`- URL: ${r.url}`)
    if (r.trust != null) lines.push(`- Trust: ${r.trust}`)
    if (r.snippet || r.content) lines.push(`- ${r.snippet || r.content}`)
    lines.push('')
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown' })
  downloadBlob(blob, `binary-engine-search-${Date.now()}.md`)
}

function exportJson(): void {
  const c = activeId ? conversations.find((x) => x.id === activeId) : null
  if (!c) return
  const blob = new Blob([JSON.stringify(c, null, 2)], {
    type: 'application/json',
  })
  downloadBlob(blob, `binary-engine-search-${Date.now()}.json`)
}

function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

// ---------- Search ----------

async function doSearch(): Promise<void> {
  const input = $('#search-input') as HTMLInputElement | null
  if (!input) return
  const query = input.value.trim()
  if (!query) return
  const role = activeRoleValue()

  lastQuery = query
  lastResults = []
  lastLatency = 0
  activePanel = 'chat'
  render()

  const activity = $('#agent-activity') as HTMLElement | null
  if (activity) renderAgentActivity(activity, 'searching', 'Contacting /find')

  try {
    const t0 = performance.now()
    const data = await searchService.search(query, role)
    lastLatency = Math.round(performance.now() - t0)
    lastResults = data.results

    const conv: Conversation = {
      id: `conv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      title: query.slice(0, 60),
      query,
      role,
      results: data.results,
      latencyMs: lastLatency,
      timestamp: Date.now(),
      loading: false,
      error: null,
    }
    conversations.unshift(conv)
    saveConversations()
    activeId = conv.id

    const answer = $('#answer-panel') as HTMLElement | null
    const eff = $('#efficiency-panel') as HTMLElement | null
    const act = $('#agent-activity') as HTMLElement | null
    if (answer) renderAnswerPanel(answer, data.results, query)
    if (eff) {
      const metrics = computeMetrics(query, data.results)
      renderEfficiency(eff, metrics)
    }
    if (act) renderAgentActivity(act, 'done', 'Completed')
  } catch (e) {
    const act = $('#agent-activity') as HTMLElement | null
    if (act) renderAgentActivity(act, 'done', 'Error')
    const answer = $('#answer-panel') as HTMLElement | null
    if (answer) {
      const msg = e instanceof Error ? e.message : String(e)
      answer.innerHTML = `
        <div class="answer-panel">
          <div class="answer-header"><span class="answer-title">Error</span></div>
          <div class="answer-body"><div class="error-box">${escapeHtml(msg)}</div></div>
          <div class="answer-actions"><button type="button" class="btn-outline" id="btn-search-again">Try again</button></div>
        </div>
      `
      $('#btn-search-again')?.addEventListener('click', () => {
        const inp = $('#search-input') as HTMLInputElement | null
        if (inp) inp.focus()
      })
    }
  } finally {
    render()
  }
}

// ---------- Chat render ----------

function renderChat(container: HTMLElement): void {
  const c =
    activeId ? conversations.find((x) => x.id === activeId) : null
  if (!c) {
    container.innerHTML = ''
    return
  }

  const metrics = computeMetrics(c.query, c.results)

  container.innerHTML = `
    <div class="chat-scroll">
      <div class="chat-header">
        <h2>Results for "${escapeHtml(c.query)}"</h2>
        <p class="chat-meta">Role: ${escapeHtml(c.role)} · ${c.latencyMs} ms · ${c.results.length} result${c.results.length === 1 ? '' : 's'}</p>
      </div>

      <div class="agent-activity-placeholder" id="agent-activity"></div>

      <div id="answer-panel"></div>

      <div class="results-grid">
        ${c.results
          .map(
            (r, i) => `
          <div class="result-card-wrapper">
            ${
              /* inline card rendered */
              ''
            }
          </div>
        `,
          )
          .join('') || `<div class="empty">No results returned.</div>`}
      </div>

      <div id="efficiency-panel"></div>
    </div>

    <div class="chat-input-wrap">
      <div class="chat-input-inner">
        <input type="text" id="search-input" class="field-input" placeholder="Ask a question..." value="${escapeHtml(c.query)}" />
        <button type="button" class="btn-primary" id="search-btn">Search</button>
      </div>
    </div>

    <div class="chat-hint">Enter to search · Shift+Enter new line · Ctrl+K new search</div>
  `

  // Render result cards into wrappers after DOM exists
  setTimeout(() => {
    const wrappers = $$('.result-card-wrapper', container)
    c.results.forEach((r, i) => {
      const wrapper = wrappers[i]
      if (wrapper) renderResultCard(wrapper, r, i)
    })

    const act = $('#agent-activity') as HTMLElement | null
    if (act) renderAgentActivity(act, 'done', 'Completed')
    const answer = $('#answer-panel') as HTMLElement | null
    if (answer) renderAnswerPanel(answer, c.results, c.query)
    const eff = $('#efficiency-panel') as HTMLElement | null
    if (eff) renderEfficiency(eff, metrics)
  }, 0)

  // wire search input
  const input = $('#search-input') as HTMLInputElement | null
  const btn = $('#search-btn') as HTMLButtonElement | null
  if (input) {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        doSearch()
      }
    })
  }
  if (btn) btn.addEventListener('click', doSearch)

  $$('.btn-copy-url', container).forEach((el) => {
    el.addEventListener('click', () => {
      const url = el.getAttribute('data-url')!
      navigator.clipboard.writeText(url)
    })
  })
}

// ---------- Main render ----------

function render(): void {
  const roleSel = $('#role-selector')
  const history = $('#conversation-list')
  const analytics = $('#analytics-panel')
  const settings = $('#settings-panel')

  if (roleSel) renderRoleSelector(roleSel)
  if (history) renderConversationList(history)
  if (analytics) renderAnalytics(analytics)
  if (settings) renderSettings(settings)

  const welcome = $('#welcome-screen')
  const chat = $('#chat-window')
  const panelHeader = $('#panel-header')

  if (!activeId && activePanel === null) {
    if (welcome) welcome.style.display = 'block'
    if (chat) chat.style.display = 'none'
  } else if (activePanel === 'chat') {
    if (welcome) welcome.style.display = 'none'
    if (chat) {
      chat.style.display = 'block'
      renderChat(chat)
    }
  }

  if (panelHeader) {
    if (activePanel === 'chat') {
      panelHeader.innerHTML = `
        <button type="button" class="btn-icon" id="btn-back-list" title="Back to history">←</button>
        <span class="panel-title">${escapeHtml(lastQuery || 'Search')}</span>
        <span class="panel-chip">${escapeHtml(currentRole)}</span>
      `
      $('#btn-back-list')?.addEventListener('click', () => {
        activePanel = null
        render()
      })
    } else if (activePanel === 'analytics' || activePanel === 'settings') {
      panelHeader.innerHTML = `
        <button type="button" class="btn-icon" id="btn-back-list" title="Back">←</button>
        <span class="panel-title">${escapeHtml(activePanel === 'analytics' ? 'Analytics' : 'Settings')}</span>
      `
      $('#btn-back-list')?.addEventListener('click', () => {
        activePanel = null
        render()
      })
    } else {
      panelHeader.innerHTML = ''
    }
  }
}

// ---------- Sidebar / shell ----------

function renderSidebar(): void {
  const sidebar = $('#sidebar') as HTMLElement | null
  if (!sidebar) return
  sidebar.innerHTML = `
    <div class="sidebar-brand">
      <span class="brand-mark">B</span>
      <span class="brand-name">Binary Engine Search</span>
    </div>
    <nav class="sidebar-nav">
      <button type="button" class="nav-item ${activePanel === null ? 'nav-active' : ''}" data-panel="null" title="Home">
        <span class="nav-icon">⌂</span><span class="nav-label">Home</span>
      </button>
      <button type="button" class="nav-item ${activePanel === 'chat' ? 'nav-active' : ''}" data-panel="chat" title="Chat">
        <span class="nav-icon">💬</span><span class="nav-label">Chat</span>
      </button>
      <button type="button" class="nav-item ${activePanel === 'analytics' ? 'nav-active' : ''}" data-panel="analytics" title="Analytics">
        <span class="nav-icon">📊</span><span class="nav-label">Analytics</span>
      </button>
      <button type="button" class="nav-item ${activePanel === 'settings' ? 'nav-active' : ''}" data-panel="settings" title="Settings">
        <span class="nav-icon">⚙</span><span class="nav-label">Settings</span>
      </button>
    </nav>
    <div class="sidebar-spacer"></div>
    <div class="sidebar-footer">
      <div class="sidebar-user">
        <span class="sidebar-user-name">User</span>
        <button type="button" class="btn-icon" id="btn-toggle-sidebar" title="Collapse sidebar">‹</button>
      </div>
    </div>
  `

  $$('.nav-item', sidebar).forEach((el) => {
    el.addEventListener('click', () => {
      const panel = el.getAttribute('data-panel')!
      activePanel = panel === 'null' ? null : (panel as PanelId)
      if (window.innerWidth < 768) {
        sidebar.classList.remove('open')
      }
      render()
    })
  })

  $('#btn-toggle-sidebar')?.addEventListener('click', () => {
    sidebar.classList.toggle('open')
  })
}

// ---------- Init ----------

function init(): void {
  app.innerHTML = `
    <header class="top-header">
      <button type="button" class="btn-icon" id="btn-menu" title="Menu">☰</button>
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
  `

  renderSidebar()

  const body = $('#app-body') as HTMLElement | null
  if (!body) return

  body.innerHTML = `
    <div id="welcome-screen" class="welcome-screen"></div>
    <div id="chat-window" class="chat-window"></div>
    <div id="analytics-panel" class="panel"></div>
    <div id="settings-panel" class="panel"></div>
  `

  render()

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
      e.preventDefault()
      const input = $('#search-input') as HTMLInputElement | null
      if (input) {
        input.value = ''
        input.focus()
        activePanel = 'chat'
        activeId = null
        render()
      }
    }
  })

  $('#btn-menu')?.addEventListener('click', () => {
    const sidebar = $('#sidebar') as HTMLElement | null
    if (sidebar) sidebar.classList.toggle('open')
  })
}

init()
