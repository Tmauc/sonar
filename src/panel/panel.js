// Sidebar panel: health overview, accounts, MCP servers, skills and plugins at a glance.
import {
  actionButton,
  alertDetail,
  alertRequest,
  alertTitle,
  bindSharedActions,
  createStore,
  createToast,
  esc,
  host,
  icon,
  leakStatusPill,
  leakText,
  pill,
  progressBar,
  providerIcon,
  providerLabel,
  quotaTone,
  renderKeepingFocus,
  requestSnapshot,
  scopePill,
  severityTone,
  t
} from '../ui/common.js'

const MAX_SKILL_GROUPS = 45
const HEALTH_RING_RADIUS = 21
const USER_SCOPES = ['work', 'personal', 'shared']

const view = { tab: 'overview', mcpQuery: '', mcpFilter: 'all', skillQuery: '', skillFilter: 'all' }
const $ = (id) => document.getElementById(id)
const store = createStore(() => renderKeepingFocus(render))
const toast = createToast($('toast'))

/** 100 minus weighted penalties, floored at 20 so a busy setup never reads as zero. */
function healthScore(s) {
  const missingRepos = s.scopeCoverage.reduce((total, c) => total + c.missingRepos.length, 0)
  const score =
    100 -
    s.summary.leakCount * 18 -
    s.summary.orphanAccountCount * 6 -
    Math.min(16, missingRepos * 3) -
    Math.min(12, Math.floor(s.summary.duplicateSkillNames * 0.7)) -
    Math.min(6, Math.floor(s.summary.deadPathCount * 0.5))
  return Math.max(20, Math.min(100, score))
}

function scopeSwitch(mcp) {
  const m = t()
  const buttons = USER_SCOPES.map((scope) =>
    actionButton(store, {
      request: 'sonar.setMcpScope',
      input: { name: mcp.name, scope },
      label: m.scope[scope],
      className: `seg-btn scope-${scope}`,
      pressed: mcp.expectedScope === scope
    })
  ).join('')
  return `<div class="seg" role="group" aria-label="${esc(m.scopeGroup)}">${buttons}</div>`
}

function alertCard(alert) {
  const m = t()
  const request = alertRequest(alert)
  const action = request
    ? actionButton(store, { ...request, request: request.name, label: m.alertActions[alert.actionKind], className: 'mini-btn primary' })
    : ''
  const copy = alert.command ? `<button type="button" class="mini-btn" data-copy="${esc(alert.command)}">${esc(m.copy)}</button>` : ''
  return `<div class="alert-card ${esc(alert.severity)}">
    <div class="row">
      <div class="alert-title">${esc(alertTitle(alert))}</div>
      ${pill(m.category[alert.category] ?? alert.category, severityTone(alert.severity))}
    </div>
    <div class="alert-detail">${esc(alertDetail(alert))}</div>
    ${action || copy ? `<div class="row actions-row"><div class="row-wrap">${action}</div>${copy}</div>` : ''}
  </div>`
}

function renderOverview(s) {
  const m = t()
  const score = healthScore(s)
  const circumference = 2 * Math.PI * HEALTH_RING_RADIUS
  const ringColor = score >= 85 ? 'var(--success)' : score >= 65 ? 'var(--warning)' : 'var(--danger)'
  const missingTotal = s.scopeCoverage.reduce((total, c) => total + c.missingRepos.length, 0)
  const headline = s.summary.leakCount > 0 ? m.health.leaks(s.summary.leakCount) : missingTotal > 0 ? m.health.missing(missingTotal) : m.health.ok
  const drift = [
    s.summary.duplicateSkillNames > 0 ? m.health.duplicates(s.summary.duplicateSkillNames) : '',
    s.summary.orphanAccountCount > 0 ? m.health.orphans(s.summary.orphanAccountCount) : '',
    s.summary.deadPathCount > 0 ? m.health.stale(s.summary.deadPathCount) : ''
  ].filter(Boolean)

  const quotaAccounts = s.accounts.filter((a) => a.sessionUsedPercent !== null || a.weeklyUsedPercent !== null)
  const guardPill = s.guard.locked ? pill(m.guardLocked(s.guard.activeAgentCount, s.guard.claudeLocks.length), 'warn') : pill(m.guardClear, 'ok')
  const quotas = quotaAccounts.length
    ? `<div class="sec-head"><span class="sec-title">${esc(m.sections.quotas)}</span>${guardPill}</div>
       <div class="card stack">${quotaAccounts
         .map((a) => {
           const peak = Math.max(a.sessionUsedPercent ?? 0, a.weeklyUsedPercent ?? 0)
           return `<div>
             <div class="row">
               <span class="row-wrap">${providerIcon(a.provider, true)}<strong>${esc(a.email.split('@')[0])}</strong></span>
               <span class="mono muted">5h ${a.sessionUsedPercent ?? '—'}% · 7d ${a.weeklyUsedPercent ?? '—'}%</span>
             </div>
             ${progressBar(peak, quotaTone(peak))}
           </div>`
         })
         .join('')}</div>`
    : ''

  const isolation = s.scopeCoverage.length
    ? `<div class="sec-head"><span class="sec-title">${esc(m.sections.isolation)}</span></div>
       <div class="card stack">${s.scopeCoverage
         .map((c) => {
           const percent = c.totalRepos > 0 ? Math.round((c.coveredRepos / c.totalRepos) * 100) : 100
           const tone = c.missingRepos.length === 0 ? 'ok' : 'warn'
           const missing = c.missingRepos.map((p) => p.split('/').pop()).join(', ')
           return `<div>
             <div class="row"><strong>${esc(c.label)}</strong>${pill(`${c.coveredRepos}/${c.totalRepos} (${percent}%)`, tone)}</div>
             ${progressBar(percent, tone)}
             ${missing ? `<div class="item-meta">${esc(m.sections.noLocalRules)}: ${esc(missing)}</div>` : ''}
           </div>`
         })
         .join('')}</div>`
    : ''

  const alerts = s.alerts.length
    ? `<div class="sec-head"><span class="sec-title">${esc(m.sections.priorities(s.alerts.length))}</span></div>
       <div class="stack">${s.alerts.map(alertCard).join('')}</div>`
    : ''

  const card = (tab, filter, label, badge, value, foot) => `<button type="button" class="bento-card" data-jump="${tab}" data-filter="${filter}">
      <div class="bento-head"><span class="bento-label">${esc(label)}</span>${badge}</div>
      <div class="bento-val num">${value}</div>
      <div class="bento-foot">${foot}</div>
    </button>`
  const { summary } = s

  return `
    <div class="hero">
      <div class="ring">
        <svg viewBox="0 0 54 54" aria-hidden="true">
          <circle cx="27" cy="27" r="${HEALTH_RING_RADIUS}" fill="none" stroke="var(--surface-2)" stroke-width="5" />
          <circle cx="27" cy="27" r="${HEALTH_RING_RADIUS}" fill="none" stroke="${ringColor}" stroke-width="5" stroke-linecap="round"
            stroke-dasharray="${((score / 100) * circumference).toFixed(1)} ${circumference.toFixed(1)}" />
        </svg>
        <div class="ring-score num">${score}</div>
      </div>
      <div class="hero-body">
        <div class="hero-title">${esc(headline)}</div>
        <div class="hero-desc">${esc(drift.length ? drift.join(' · ') : m.health.noDrift)}</div>
      </div>
    </div>
    <div class="bento">
      ${card('mcp', summary.leakCount > 0 ? 'leaks' : 'all', m.cards.mcp, summary.leakCount > 0 ? pill(m.cards.leaks(summary.leakCount), 'danger') : pill(m.cards.clean, 'ok'), summary.mcpCount, esc(m.cards.acrossTools(s.detectedHarnesses.length || 1)))}
      ${card('skills', summary.duplicateSkillNames > 0 ? 'dupes' : 'all', m.cards.skills, pill(m.cards.dupes(summary.duplicateSkillNames), summary.duplicateSkillNames > 0 ? 'warn' : 'ok'), summary.skillCount, esc(m.cards.tokens((summary.totalSkillTokens / 1000).toFixed(1))))}
      ${card('accounts', 'all', m.cards.accounts, summary.orphanAccountCount > 0 ? pill(m.cards.orphans(summary.orphanAccountCount), 'warn') : pill(m.cards.synced, 'ok'), summary.accountCount, ['claude', 'codex', 'antigravity', 'cursor'].map((p) => providerIcon(p, true)).join(' '))}
      ${card('plugins', 'all', m.cards.plugins, pill(m.active, 'muted'), summary.pluginCount, esc(m.cards.orcaAndExternal))}
    </div>
    ${quotas}${isolation}${alerts}`
}

function renderAccounts(s) {
  const m = t()
  const quota = (label, percent) => `<div>
      <div class="quota-label"><span>${esc(label)}</span><span class="mono">${percent ?? '—'}%</span></div>
      ${progressBar(percent, quotaTone(percent))}
    </div>`
  return `<div class="stack">${s.accounts
    .map((a) => {
      const state = a.orphan ? m.orphan : a.active ? m.active : m.inactive
      const hasQuotas = a.sessionUsedPercent !== null || a.weeklyUsedPercent !== null
      return `<div class="item">
        <div class="row">
          <div class="row-wrap">
            ${providerIcon(a.provider)}
            <div>
              <div class="row-wrap"><span class="dot ${a.orphan ? 'dot-danger' : a.active ? 'dot-ok' : 'dot-muted'}"></span><span class="item-name">${esc(a.email)}</span></div>
              <div class="item-meta">${esc(providerLabel(a.provider))} · ${esc(state)}</div>
            </div>
          </div>
          ${scopePill(a)}
        </div>
        ${hasQuotas ? `<div class="quota-grid">${quota(m.window5h, a.sessionUsedPercent)}${quota(m.window7d, a.weeklyUsedPercent)}</div>` : ''}
      </div>`
    })
    .join('')}</div>`
}

function filterChips(key, options) {
  return `<div class="chip-bar">${options
    .map(([value, label]) => `<button type="button" class="chip" data-view-key="${key}" data-view-value="${value}" aria-pressed="${view[key] === value}">${esc(label)}</button>`)
    .join('')}</div>`
}

function renderMcps(s) {
  const m = t()
  const query = view.mcpQuery.trim().toLowerCase()
  const rows = s.mcps.filter(
    (mcp) =>
      (!query || mcp.name.toLowerCase().includes(query)) &&
      !(view.mcpFilter === 'leaks' && mcp.leakStatus === 'ok') &&
      !(view.mcpFilter === 'unused' && mcp.calls30d > 0)
  )
  const list = rows
    .map((mcp) => {
      const harnesses = Array.from(new Set(mcp.bindings.map((b) => b.harness)))
      const leak = leakText(mcp)
      const blockedRepos = { 'personal-in-work-blocked': mcp.deniedInWorkRepos, 'work-in-personal-blocked': mcp.deniedInPersonalRepos }[mcp.leakCode] ?? []
      const leakHtml = !leak
        ? ''
        : blockedRepos.length
          ? `<details class="repo-drop"><summary>${esc(leak)}</summary><div class="repo-drop-list">${blockedRepos.map((repo) => `<div class="repo-drop-item mono">${esc(repo)}</div>`).join('')}</div></details>`
          : `<div class="item-meta warn-text">${esc(leak)}</div>`
      return `<div class="item">
        <div class="row"><span class="item-name mono">${esc(mcp.name)}</span>${leakStatusPill(mcp)}</div>
        <div class="row" style="margin-top:6px">
          <div class="row-wrap">
            ${harnesses.map((h) => `<span class="pill pill-muted">${providerIcon(h, true)}${esc(providerLabel(h))}</span>`).join('')}
            ${pill(m.calls30d(mcp.calls30d), 'muted')}
          </div>
          ${scopeSwitch(mcp)}
        </div>
        ${leakHtml}
      </div>`
    })
    .join('')
  return `
    <input id="mcp-search" class="search-box" type="search" aria-label="${esc(m.search.mcp)}" placeholder="${esc(m.search.mcp)}" value="${esc(view.mcpQuery)}" />
    ${filterChips('mcpFilter', [['all', m.filters.all(s.mcps.length)], ['leaks', m.filters.leaks], ['unused', m.filters.unused]])}
    ${rows.length ? `<div class="stack">${list}</div>` : `<div class="empty">${esc(m.empty.mcp)}</div>`}`
}

function skillCopyRow(skill, isDuplicate) {
  const m = t()
  const badges = [
    skill.filePath?.includes('/.trash/') ? pill('.trash', 'danger') : '',
    skill.managedSync ? pill('Sync', 'muted') : skill.managed ? pill(m.managed, 'muted') : '',
    skill.isSymlink ? pill('symlink', 'muted') : ''
  ].join('')
  const trash =
    isDuplicate && skill.filePath && !skill.managed
      ? actionButton(store, { request: 'sonar.trashSkill', input: { filePath: skill.filePath }, label: m.buttons.trash, title: m.buttons.trash, className: 'icon-btn danger', content: icon('trash', 12) })
      : ''
  const path = skill.filePath
    ? `<div class="path-box"><code title="${esc(skill.filePath)}">${esc(skill.filePath)}</code><div class="row-wrap">${trash}<button type="button" class="icon-btn" data-copy="${esc(skill.filePath)}" title="${esc(m.copy)}" aria-label="${esc(m.copy)}">${icon('copy', 12)}</button></div></div>`
    : ''
  return `<div class="copy-row">
    <div class="row"><span class="item-meta">${esc(skill.sourceLabel)} · ${esc(m.estTokens(skill.estTokens))}</span><div class="row-wrap">${badges}</div></div>
    ${path}
  </div>`
}

function renderSkills(s) {
  const m = t()
  const query = view.skillQuery.trim().toLowerCase()
  const matches = (skill) => [skill.name, skill.sourceLabel, skill.filePath ?? ''].some((field) => field.toLowerCase().includes(query))
  const filtered = s.skills.filter(
    (skill) =>
      (!query || matches(skill)) &&
      !(view.skillFilter === 'dupes' && skill.duplicateCount <= 1) &&
      !(view.skillFilter === 'used' && skill.calls30d === 0) &&
      !(view.skillFilter === 'unused' && skill.calls30d > 0)
  )
  // One card per skill name, so duplicates sit together.
  const groups = new Map()
  for (const skill of filtered) {
    const group = groups.get(skill.name) ?? { name: skill.name, copies: [], calls30d: 0, maxTokens: 0 }
    group.copies.push(skill)
    group.calls30d = Math.max(group.calls30d, skill.calls30d)
    group.maxTokens = Math.max(group.maxTokens, skill.estTokens)
    groups.set(skill.name, group)
  }
  const maxTokens = Math.max(1, ...s.skills.map((skill) => skill.estTokens))
  const cards = Array.from(groups.values())
    .slice(0, MAX_SKILL_GROUPS)
    .map((group) => {
      const duplicates = Math.max(...group.copies.map((copy) => copy.duplicateCount))
      return `<div class="item">
        <div class="row">
          <span class="item-name mono">${esc(group.name)}</span>
          <div class="row-wrap">${duplicates > 1 ? pill(`×${duplicates}`, 'warn') : ''}${pill(`${group.calls30d}×`, group.calls30d > 0 ? 'ok' : 'muted')}</div>
        </div>
        ${group.copies.map((copy) => skillCopyRow(copy, duplicates > 1)).join('')}
        ${progressBar(Math.round((group.maxTokens / maxTokens) * 100), 'accent')}
      </div>`
    })
    .join('')
  return `
    <input id="skill-search" class="search-box" type="search" aria-label="${esc(m.search.skills)}" placeholder="${esc(m.search.skills)}" value="${esc(view.skillQuery)}" />
    ${filterChips('skillFilter', [['all', m.filters.all(s.skills.length)], ['dupes', m.filters.dupes], ['used', m.filters.used], ['unused', m.filters.unused]])}
    <div class="item-meta" style="margin-bottom:7px">${esc(m.shownOf(Math.min(groups.size, MAX_SKILL_GROUPS), groups.size))}</div>
    ${groups.size ? `<div class="stack">${cards}</div>` : `<div class="empty">${esc(m.empty.skills)}</div>`}`
}

function renderPlugins(s) {
  const byHarness = new Map()
  for (const plugin of s.plugins) byHarness.set(plugin.harness, [...(byHarness.get(plugin.harness) ?? []), plugin])
  return Array.from(byHarness.entries())
    .map(
      ([harness, plugins]) => `
      <div class="sec-head"><span class="sec-title">${providerIcon(harness, true)}${esc(providerLabel(harness))} (${plugins.length})</span></div>
      <div class="stack">${plugins
        .map(
          (p) => `<div class="item"><div class="row">
            <div class="row-wrap"><span class="dot ${p.status === 'running' || p.status === 'active' ? 'dot-ok' : 'dot-muted'}"></span><span class="item-name">${esc(p.name)}</span></div>
            ${pill(p.version, 'muted')}
          </div></div>`
        )
        .join('')}</div>`
    )
    .join('')
}

const RENDERERS = { overview: renderOverview, accounts: renderAccounts, mcp: renderMcps, skills: renderSkills, plugins: renderPlugins }

function renderChrome() {
  const m = t()
  $('btn-matrix').textContent = `${m.matrix} ↗`
  $('btn-matrix').title = m.openMatrix
  $('btn-refresh').textContent = '↻'
  $('btn-refresh').setAttribute('aria-label', m.refresh)
  $('btn-refresh').title = m.refresh
  for (const button of document.querySelectorAll('.nav-btn')) {
    button.textContent = m.tabs[button.dataset.tab]
    button.setAttribute('aria-selected', String(button.dataset.tab === view.tab))
  }
  $('busy-bar').classList.toggle('hidden', !store.busyKey)
  $('busy-text').textContent = m.running
}

function render() {
  renderChrome()
  const s = store.snapshot
  if (!s) {
    $('sub-meta').textContent = t().scanning
    const loading = $('loading-msg')
    if (loading) loading.textContent = t().scanning
    return
  }
  const minutes = Math.max(0, Math.round((Date.now() - s.generatedAt) / 60_000))
  $('sub-meta').textContent = minutes === 0 ? t().updatedNow(s.durationMs) : t().updatedAgo(minutes, s.durationMs)
  $('content').innerHTML = RENDERERS[view.tab](s)
}

async function loadSnapshot(force) {
  $('btn-refresh').disabled = true
  try {
    store.setSnapshot(await requestSnapshot(force))
  } catch (err) {
    $('content').innerHTML = `<div class="empty" style="color:var(--danger)">${esc(err?.message ?? err)}</div>`
  } finally {
    $('btn-refresh').disabled = false
  }
}

bindSharedActions(document.body, store, toast)

document.body.addEventListener('click', (event) => {
  const button = event.target.closest('button')
  if (!button) return
  if (button.dataset.tab) view.tab = button.dataset.tab
  else if (button.dataset.jump) {
    view.tab = button.dataset.jump
    if (view.tab === 'mcp') view.mcpFilter = button.dataset.filter
    if (view.tab === 'skills') view.skillFilter = button.dataset.filter
  } else if (button.dataset.viewKey) view[button.dataset.viewKey] = button.dataset.viewValue
  else return
  render()
})

document.body.addEventListener('input', (event) => {
  if (event.target.id === 'mcp-search') view.mcpQuery = event.target.value
  else if (event.target.id === 'skill-search') view.skillQuery = event.target.value
  else return
  renderKeepingFocus(render)
})

$('btn-refresh').addEventListener('click', () => loadSnapshot(true))
$('btn-matrix').addEventListener('click', async () => {
  try {
    const result = await host().plugin.request('sonar.openMatrix', null, { timeoutMs: 30_000 })
    if (!result.opened) toast(t().open[result.reason] ?? t().open.error)
  } catch (err) {
    toast(String(err?.message ?? err))
  }
})

render()
loadSnapshot(false)
