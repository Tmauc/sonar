// Full-page matrix editor (`.sonar.json`): every MCP server and skill against every tool, account and repo.
import {
  actionButton,
  alertDetail,
  alertRequest,
  alertTitle,
  bindSharedActions,
  copyToClipboard,
  createStore,
  createToast,
  esc,
  formatDate,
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

const USER_SCOPES = ['work', 'personal', 'shared']
const view = {
  tab: 'mapping',
  mappingMode: 'repos',
  mappingQuery: '',
  skillMapMode: 'tools',
  skillMapQuery: '',
  skillMapFilter: 'editable',
  mcpQuery: '',
  mcpFilter: 'all',
  skillQuery: '',
  skillFilter: 'all',
  skillSort: 'tokens'
}
const $ = (id) => document.getElementById(id)
const store = createStore(() => renderKeepingFocus(render))
const toast = createToast($('toast'))
const NONE = '<span class="none">—</span>'

/** "Claude (name@example.com)" → "name"; the shared skills folder gets its translated name. */
function targetLabel(target) {
  if (target.harness === 'shared') return t().scope.shared
  return target.label.replace(/^Claude \(([^@)]+)(@[^)]*)?\)$/, '$1')
}

const repoHeader = (repo) => `<th class="center" title="${esc(repo.shortPath)}">${esc(repo.name)}</th>`
const targetHeader = (target, title) =>
  `<th class="center" title="${esc(title)}">${providerIcon(target.harness, true)}${esc(targetLabel(target))}${target.readonly ? ` ${icon('lock', 10)}` : ''}</th>`

function segmented(key, options, ariaLabel) {
  return `<div class="seg" role="group" aria-label="${esc(ariaLabel)}">${options
    .map(([value, label]) => `<button type="button" class="seg-btn scope-work" data-view-key="${key}" data-view-value="${value}" aria-pressed="${view[key] === value}">${esc(label)}</button>`)
    .join('')}</div>`
}

const searchBox = (key, placeholder) =>
  `<input type="search" data-view-input="${key}" id="search-${key}" aria-label="${esc(placeholder)}" placeholder="${esc(placeholder)}" value="${esc(view[key])}" />`

function selectBox(key, options, ariaLabel) {
  return `<select data-view-input="${key}" aria-label="${esc(ariaLabel)}">${options
    .map(([value, label]) => `<option value="${value}"${view[key] === value ? ' selected' : ''}>${esc(label)}</option>`)
    .join('')}</select>`
}

/** ON / OFF toggle cell that calls the worker. */
function toggleCell(request, input, active, offClass = '') {
  const m = t()
  const label = active ? m.on : offClass ? m.blocked : m.off
  return `<td class="center">${actionButton(store, { request, input, label, className: `map-btn ${active ? 'on' : offClass}`, pressed: active })}</td>`
}

const table = (head, rows) => `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`

function renderMapping(s) {
  const m = t()
  const query = view.mappingQuery.trim().toLowerCase()
  const mcps = s.mcps.filter((mcp) => !query || mcp.name.toLowerCase().includes(query))
  let body
  if (view.mappingMode === 'repos') {
    body = s.repoStates.length
      ? table(
          `<th>${esc(m.columns.mcp)}</th>${s.repoStates.map(repoHeader).join('')}`,
          mcps
            .map(
              (mcp) => `<tr><td><strong class="mono">${esc(mcp.name)}</strong></td>${s.repoStates
                .map((repo) => {
                  const denied = repo.deniedMcps.includes(mcp.name)
                  return toggleCell('sonar.toggleRepoMcp', { repoPath: repo.path, mcpName: mcp.name, allow: denied }, !denied, 'blocked')
                })
                .join('')}</tr>`
            )
            .join('')
        )
      : `<div class="empty">${esc(m.empty.repos)}</div>`
  } else {
    const targets = s.toolTargets
    body = table(
      `<th>${esc(m.columns.mcp)}</th>${targets.map((target) => targetHeader(target, target.configPath)).join('')}<th>${esc(m.columns.actions)}</th>`,
      mcps
        .map((mcp) => {
          const editableActive = targets.some((target) => !target.readonly && target.activeMcps.includes(mcp.name))
          const badges = [mcp.paused ? pill(m.paused, 'warn') : '', mcp.needsAuth ? pill(m.authNeeded, 'danger') : ''].join(' ')
          const cells = targets
            .map((target) => {
              const active = target.activeMcps.includes(mcp.name)
              if (target.readonly) return `<td class="center" title="${esc(m.readonlyTip)}">${active ? pill(m.on, 'ok') : NONE}</td>`
              return toggleCell('sonar.toggleToolMcp', { targetId: target.id, mcpName: mcp.name, enable: !active }, active)
            })
            .join('')
          const approve = m.buttons[mcp.autoApproved ? 'autoApprove' : 'askApprove'](mcp.name)
          const actions = [
            actionButton(store, {
              request: 'sonar.setMcpPermission',
              input: { mcpName: mcp.name, autoApprove: !mcp.autoApproved },
              label: approve,
              title: approve,
              className: `icon-btn ${mcp.autoApproved ? 'on' : ''}`,
              content: icon(mcp.autoApproved ? 'shieldCheck' : 'shield'),
              pressed: Boolean(mcp.autoApproved)
            }),
            mcp.paused
              ? actionButton(store, { request: 'sonar.resumeMcp', input: { mcpName: mcp.name }, label: m.buttons.resume, title: m.buttons.resume, className: 'icon-btn on', content: icon('play') })
              : editableActive
                ? actionButton(store, { request: 'sonar.pauseMcp', input: { mcpName: mcp.name }, label: m.buttons.pause, title: m.buttons.pause, className: 'icon-btn', content: icon('pause') })
                : '',
            `<button type="button" class="icon-btn" data-copy="${esc(`claude mcp get ${mcp.name} # or run /mcp inside Claude to log in or out`)}" title="${esc(m.buttons.copyLogin)}" aria-label="${esc(m.buttons.copyLogin)}">${icon('key')}</button>`,
            editableActive || mcp.paused
              ? actionButton(store, { request: 'sonar.deleteMcp', input: { mcpName: mcp.name }, label: m.buttons.delete, title: m.buttons.delete, className: 'icon-btn danger', content: icon('trash') })
              : ''
          ].join('')
          return `<tr><td><strong class="mono">${esc(mcp.name)}</strong> ${badges}</td>${cells}<td><div class="acts">${actions}</div></td></tr>`
        })
        .join('')
    )
  }
  return `
    <div class="toolbar">
      ${segmented('mappingMode', [['repos', m.mapping.repos], ['tools', m.mapping.tools]], m.tabs.mapping)}
      ${searchBox('mappingQuery', m.search.mcp)}
    </div>
    <div class="meta hint">${esc(view.mappingMode === 'repos' ? m.mapping.reposHint : m.mapping.toolsHint)}</div>
    ${body}`
}

/** One row per skill name, merged across every copy on disk and every folder that links it. */
function skillRows(s) {
  const byName = new Map()
  const entry = (name) => {
    if (!byName.has(name)) byName.set(name, { name, description: '', filePath: null, hasUserCopy: false, onlyManaged: true, paused: false, calls30d: 0 })
    return byName.get(name)
  }
  for (const skill of s.skills) {
    const row = entry(skill.name)
    row.description ||= skill.description
    if (!skill.managed) {
      row.hasUserCopy = true
      row.onlyManaged = false
      if (skill.filePath) row.filePath = skill.filePath
    }
    row.filePath ||= skill.filePath
    row.paused ||= skill.paused
    row.calls30d = Math.max(row.calls30d, skill.calls30d)
  }
  for (const holder of [...s.skillTargets, ...s.repoSkillStates]) {
    for (const name of holder.activeSkills) {
      const row = entry(name)
      row.hasUserCopy = true
      row.onlyManaged = false
    }
  }
  return byName
}

function renderSkillMapping(s) {
  const m = t()
  const query = view.skillMapQuery.trim().toLowerCase()
  const isActive = (name) => s.skillTargets.some((target) => target.activeSkills.includes(name)) || s.repoSkillStates.some((repo) => repo.activeSkills.includes(name))
  const byName = skillRows(s)
  const rows = Array.from(byName.values())
    .filter(
      (skill) =>
        (!query || skill.name.toLowerCase().includes(query) || skill.description.toLowerCase().includes(query)) &&
        !(view.skillMapFilter === 'editable' && !(skill.hasUserCopy || skill.paused)) &&
        !(view.skillMapFilter === 'paused' && !skill.paused)
    )
    .sort((a, b) => Number(b.paused) - Number(a.paused) || b.calls30d - a.calls30d || a.name.localeCompare(b.name))

  let body
  if (view.skillMapMode === 'tools') {
    body = table(
      `<th>${esc(m.columns.skill)}</th>${s.skillTargets.map((target) => targetHeader(target, `${target.label} — ${target.skillsDir}`)).join('')}<th>${esc(m.columns.actions)}</th>`,
      rows
        .map((skill) => {
          const active = isActive(skill.name)
          const badges = [
            skill.paused ? pill(m.paused, 'warn') : '',
            skill.onlyManaged && !active ? pill(m.managed, 'muted') : '',
            skill.calls30d > 0 ? pill(`${skill.calls30d}×`, 'ok') : ''
          ].join(' ')
          const cells = s.skillTargets
            .map((target) => toggleCell('sonar.toggleToolSkill', { targetId: target.id, skillName: skill.name, enable: !target.activeSkills.includes(skill.name) }, target.activeSkills.includes(skill.name)))
            .join('')
          const openLabel = `${m.buttons.openSkill} (${skill.filePath})`
          const actions = [
            skill.paused
              ? actionButton(store, { request: 'sonar.resumeSkill', input: { skillName: skill.name }, label: m.buttons.resume, title: m.buttons.resume, className: 'icon-btn on', content: icon('play') })
              : active
                ? actionButton(store, { request: 'sonar.pauseSkill', input: { skillName: skill.name }, label: m.buttons.pause, title: m.buttons.pause, className: 'icon-btn', content: icon('pause') })
                : '',
            skill.filePath
              ? `<button type="button" class="icon-btn" data-open-file="${esc(skill.filePath)}" title="${esc(openLabel)}" aria-label="${esc(openLabel)}">${icon('file')}</button>`
              : '',
            active || skill.paused
              ? actionButton(store, { request: 'sonar.deleteSkill', input: { skillName: skill.name }, label: m.buttons.delete, title: m.buttons.delete, className: 'icon-btn danger', content: icon('trash') })
              : ''
          ].join('')
          const description = skill.description ? `<div class="meta desc" title="${esc(skill.description)}">${esc(skill.description)}</div>` : ''
          return `<tr><td><strong class="mono">${esc(skill.name)}</strong> ${badges}${description}</td>${cells}<td><div class="acts">${actions}</div></td></tr>`
        })
        .join('')
    )
  } else {
    body = s.repoSkillStates.length
      ? table(
          `<th>${esc(m.columns.skill)}</th>${s.repoSkillStates.map(repoHeader).join('')}`,
          rows
            .map(
              (skill) => `<tr><td><strong class="mono">${esc(skill.name)}</strong> ${skill.paused ? pill(m.paused, 'warn') : ''}</td>${s.repoSkillStates
                .map((repo) => {
                  const active = repo.activeSkills.includes(skill.name)
                  return toggleCell('sonar.toggleRepoSkill', { repoPath: repo.path, skillName: skill.name, enable: !active }, active)
                })
                .join('')}</tr>`
            )
            .join('')
        )
      : `<div class="empty">${esc(m.empty.repos)}</div>`
  }
  return `
    <div class="toolbar">
      ${segmented('skillMapMode', [['tools', m.mapping.skillTools], ['repos', m.mapping.skillRepos]], m.tabs.skillmap)}
      ${searchBox('skillMapQuery', m.search.skills)}
      ${selectBox('skillMapFilter', [['editable', m.filters.editable], ['all', m.filters.all(byName.size)], ['paused', m.filters.paused]], m.columns.status)}
      <span class="meta">${esc(m.shown(rows.length))}</span>
    </div>
    <div class="meta hint">${esc(view.skillMapMode === 'tools' ? m.mapping.skillToolsHint : m.mapping.skillReposHint)}</div>
    ${body}`
}

/** G (global) / P (project) binding marker for one tool column; "!" when the project folder is gone. */
function harnessCell(mcp, predicate) {
  const matches = mcp.bindings.filter(predicate)
  if (!matches.length) return NONE
  const dead = matches.some((b) => b.deadPath)
  const levels = Array.from(new Set(matches.map((b) => (b.level === 'project' ? 'P' : 'G')))).join('+')
  const tip = matches.map((b) => `${b.accountLabel}: ${b.projectPath ?? b.configPath}${b.deadPath ? ' (missing)' : ''}`).join('\n')
  return pill(levels + (dead ? ' !' : ''), dead ? 'warn' : 'accent', tip)
}

function renderMcpMatrix(s) {
  const m = t()
  const query = view.mcpQuery.trim().toLowerCase()
  const rows = s.mcps.filter(
    (mcp) =>
      (!query || mcp.name.toLowerCase().includes(query)) &&
      !(view.mcpFilter === 'leaks' && mcp.leakStatus === 'ok') &&
      !(view.mcpFilter === 'unused' && mcp.calls30d > 0)
  )
  const columns = [
    ['orca', 'Orca', (b) => b.harness === 'orca'],
    ['claude', `Claude ${m.scope.work}`, (b) => b.harness === 'claude' && b.scope === 'work'],
    ['claude', `Claude ${m.scope.personal}`, (b) => b.harness === 'claude' && b.scope === 'personal'],
    ['codex', 'Codex', (b) => b.harness === 'codex'],
    ['antigravity', 'Antigravity', (b) => b.harness === 'antigravity'],
    ['cursor', 'Cursor', (b) => b.harness === 'cursor']
  ]
  const head = [
    `<th>${esc(m.columns.mcp)}</th>`,
    `<th>${esc(m.columns.expected)}</th>`,
    ...columns.map(([provider, label]) => `<th class="center">${providerIcon(provider, true)}${esc(label)}</th>`),
    `<th>${esc(m.columns.localRules)}</th>`,
    `<th>${esc(m.columns.calls)}</th>`,
    `<th>${esc(m.columns.status)}</th>`
  ].join('')
  const body = rows
    .map((mcp) => {
      const leak = leakText(mcp)
      const denied = mcp.deniedInWorkRepos.length || mcp.deniedInPersonalRepos.length
        ? `${m.scope.work}: ${mcp.deniedInWorkRepos.length} · ${m.scope.personal}: ${mcp.deniedInPersonalRepos.length}`
        : '—'
      const scopes = USER_SCOPES.map((scope) =>
        actionButton(store, { request: 'sonar.setMcpScope', input: { name: mcp.name, scope }, label: m.scope[scope], className: `seg-btn scope-${scope}`, pressed: mcp.expectedScope === scope })
      ).join('')
      return `<tr>
        <td><strong class="mono">${esc(mcp.name)}</strong>${leak ? `<div class="meta">${esc(leak)}</div>` : ''}</td>
        <td><div class="seg" role="group" aria-label="${esc(m.scopeGroup)}">${scopes}</div></td>
        ${columns.map(([, , predicate]) => `<td class="center">${harnessCell(mcp, predicate)}</td>`).join('')}
        <td class="meta mono">${esc(denied)}</td>
        <td class="mono">${mcp.calls30d}</td>
        <td>${leakStatusPill(mcp)}</td>
      </tr>`
    })
    .join('')
  return `
    <div class="toolbar">
      ${searchBox('mcpQuery', m.search.mcp)}
      ${selectBox('mcpFilter', [['all', m.filters.all(s.mcps.length)], ['leaks', m.filters.leaks], ['unused', m.filters.unused]], m.columns.status)}
      <span class="meta">${esc(m.mapping.legend)}</span>
    </div>
    ${rows.length ? table(head, body) : `<div class="empty">${esc(m.empty.mcp)}</div>`}`
}

const SKILL_SORTS = {
  tokens: (a, b) => b.estTokens - a.estTokens,
  dupes: (a, b) => b.duplicateCount - a.duplicateCount || a.name.localeCompare(b.name),
  calls: (a, b) => b.calls30d - a.calls30d,
  name: (a, b) => a.name.localeCompare(b.name)
}

function renderSkillExplorer(s) {
  const m = t()
  const query = view.skillQuery.trim().toLowerCase()
  const rows = s.skills
    .filter(
      (skill) =>
        (!query || skill.name.toLowerCase().includes(query) || skill.sourceLabel.toLowerCase().includes(query)) &&
        !(view.skillFilter === 'dupes' && skill.duplicateCount <= 1) &&
        !(view.skillFilter === 'used' && skill.calls30d === 0) &&
        !(view.skillFilter === 'unused' && skill.calls30d > 0)
    )
    .sort(SKILL_SORTS[view.skillSort])
  const maxTokens = Math.max(1, ...s.skills.map((skill) => skill.estTokens))
  const head = ['skill', 'source', 'providers', 'dupes', 'tokens', 'calls'].map((key) => `<th>${esc(m.columns[key])}</th>`).join('')
  const body = rows
    .map(
      (skill) => `<tr>
        <td>
          <strong class="mono">${esc(skill.name)}</strong> ${skill.managedSync ? pill('Claude Sync', 'muted') : ''} ${skill.isSymlink ? pill('symlink', 'muted') : ''}
          ${skill.filePath ? `<div class="meta mono">${esc(skill.filePath)}</div>` : ''}
          <div class="meta">${esc(skill.description)}</div>
        </td>
        <td>${esc(skill.sourceLabel)}</td>
        <td>${skill.providers.map((p) => pill(p, 'muted')).join(' ')}</td>
        <td>${skill.duplicateCount > 1 ? pill(`×${skill.duplicateCount}`, 'warn') : '1'}</td>
        <td class="mono"><span class="bar-cell">${progressBar(Math.round((skill.estTokens / maxTokens) * 100), 'accent')}<span>~${skill.estTokens}</span></span></td>
        <td class="mono">${skill.calls30d > 0 ? pill(`${skill.calls30d}×`, 'ok') : '0'}</td>
      </tr>`
    )
    .join('')
  return `
    <div class="toolbar">
      ${searchBox('skillQuery', m.search.skills)}
      ${selectBox('skillFilter', [['all', m.filters.all(s.skills.length)], ['dupes', m.filters.dupes], ['used', m.filters.used], ['unused', m.filters.unused]], m.columns.status)}
      ${selectBox('skillSort', Object.keys(SKILL_SORTS).map((key) => [key, m.sort[key]]), m.sort.name)}
      <span class="meta">${esc(m.shown(rows.length))}</span>
    </div>
    ${rows.length ? table(head, body) : `<div class="empty">${esc(m.empty.skills)}</div>`}`
}

function renderAccounts(s) {
  const m = t()
  const bar = (percent) =>
    percent === null ? `<span class="meta">—</span>` : `<span class="bar-cell">${progressBar(percent, quotaTone(percent))}<span class="mono">${percent}%</span></span>`
  const head = ['provider', 'account', 'scope', 'status', 'quota5h', 'quota7d', 'home'].map((key) => `<th>${esc(m.columns[key])}</th>`).join('')
  const body = s.accounts
    .map(
      (a) => `<tr>
        <td><span class="acts">${providerIcon(a.provider)}<strong>${esc(providerLabel(a.provider))}</strong></span></td>
        <td><strong>${esc(a.email)}</strong></td>
        <td>${scopePill(a)}</td>
        <td>${a.orphan ? pill(m.orphan, 'danger') : a.active ? pill(m.active, 'ok') : pill(m.inactive, 'muted')}</td>
        <td>${bar(a.sessionUsedPercent)}</td>
        <td>${bar(a.weeklyUsedPercent)}</td>
        <td class="mono meta">${esc(a.homePath ?? '—')}</td>
      </tr>`
    )
    .join('')
  return table(head, body)
}

function renderAlerts(s) {
  const m = t()
  const alerts = s.alerts
    .map((alert) => {
      const request = alertRequest(alert)
      return `<div class="alert-card ${esc(alert.severity)}">
        <div>
          <div><strong>${esc(alertTitle(alert))}</strong> ${pill(m.category[alert.category] ?? alert.category, severityTone(alert.severity))}</div>
          <div class="meta">${esc(alertDetail(alert))}</div>
          ${alert.command ? `<div style="margin-top:5px"><code>${esc(alert.command)}</code></div>` : ''}
        </div>
        <div class="acts">
          ${request ? actionButton(store, { request: request.name, input: request.input, label: m.alertActions[alert.actionKind], className: 'primary' }) : ''}
          ${alert.command ? `<button type="button" data-copy="${esc(alert.command)}">${esc(m.copy)}</button>` : ''}
        </div>
      </div>`
    })
    .join('')
  const coverage = s.scopeCoverage
    .map(
      (c) => `<tr>
        <td><strong>${esc(c.label)}</strong></td>
        <td class="mono">${pill(`${c.coveredRepos} / ${c.totalRepos}`, c.missingRepos.length ? 'warn' : 'ok')}</td>
        <td class="meta mono">${c.missingRepos.length ? c.missingRepos.map(esc).join('<br>') : esc(m.sections.allCovered)}</td>
      </tr>`
    )
    .join('')
  return `
    ${alerts ? `<div class="alert-list">${alerts}</div>` : ''}
    ${coverage ? table(['scope', 'coverage', 'missing'].map((key) => `<th>${esc(m.columns[key])}</th>`).join(''), coverage) : ''}
    ${!alerts && !coverage ? `<div class="empty">${esc(m.health.ok)}</div>` : ''}`
}

function renderPlugins(s) {
  const m = t()
  const head = ['plugin', 'tool', 'version', 'status', 'origin'].map((key) => `<th>${esc(m.columns[key])}</th>`).join('')
  const body = s.plugins
    .map(
      (p) => `<tr>
        <td><strong>${esc(p.name)}</strong><div class="meta mono">${esc(p.id)}</div></td>
        <td><span class="acts">${providerIcon(p.harness, true)}<strong>${esc(providerLabel(p.harness))}</strong></span></td>
        <td class="mono">${esc(p.version)}</td>
        <td>${pill(m.pluginStatus[p.status] ?? p.status, p.status === 'running' || p.status === 'active' ? 'ok' : 'muted')}</td>
        <td class="meta">${esc(m.origin[p.bundled ? 'bundled' : p.official ? 'official' : 'community'])}</td>
      </tr>`
    )
    .join('')
  return table(head, body)
}

const RENDERERS = {
  mapping: renderMapping,
  skillmap: renderSkillMapping,
  mcpMatrix: renderMcpMatrix,
  skillExplorer: renderSkillExplorer,
  accountsQuotas: renderAccounts,
  alerts: renderAlerts,
  plugins: renderPlugins
}

function renderKpis(s) {
  const m = t()
  const { summary } = s
  const kpi = (label, value, sub) => `<div class="kpi"><div class="kpi-label">${esc(label)}</div><div class="kpi-val num">${value}</div><div class="kpi-sub">${esc(sub)}</div></div>`
  return [
    kpi(m.cards.accounts, summary.accountCount, m.cards.orphanSub(summary.orphanAccountCount)),
    kpi(m.cards.mcp, summary.mcpCount, m.cards.mcpSub(summary.leakCount, summary.deadPathCount)),
    kpi(m.cards.skills, summary.skillCount, m.cards.skillsSub(summary.duplicateSkillNames, (summary.totalSkillTokens / 1000).toFixed(1))),
    kpi(m.cards.unusedSkills, summary.zombieSkillCount, m.cards.unusedSub(summary.skillCount)),
    kpi(m.cards.plugins, summary.pluginCount, m.cards.orcaAndExternal)
  ].join('')
}

function render() {
  const m = t()
  const refresh = $('btn-refresh')
  if (!refresh.disabled) refresh.textContent = m.refresh
  for (const tab of document.querySelectorAll('.tab')) {
    tab.textContent = m.tabs[tab.dataset.tab]
    tab.setAttribute('aria-selected', String(tab.dataset.tab === view.tab))
  }
  const s = store.snapshot
  if (!s) {
    $('meta').textContent = m.scanning
    return
  }
  $('guard-badge').innerHTML = s.guard.locked ? pill(m.guardLocked(s.guard.activeAgentCount, s.guard.claudeLocks.length), 'warn') : pill(m.guardClear, 'ok')
  $('meta').textContent = m.lastScan(formatDate(s.generatedAt), s.durationMs)
  $('kpis').innerHTML = renderKpis(s)
  $('view').innerHTML = RENDERERS[view.tab](s)
}

async function loadSnapshot(force) {
  const refresh = $('btn-refresh')
  refresh.disabled = true
  refresh.innerHTML = `<span class="spinner" aria-hidden="true"></span>${esc(t().scanning)}`
  try {
    store.snapshot = await requestSnapshot(force)
  } catch (err) {
    toast(String(err?.message ?? err))
  } finally {
    refresh.disabled = false
    render()
  }
}

async function openFile(filePath) {
  try {
    const result = await host().plugin.request('sonar.openFile', { path: filePath }, { timeoutMs: 15_000 })
    if (result.opened) return
    await copyToClipboard(filePath, () => {})
    toast(t().open[result.reason] ?? t().open.error)
  } catch (err) {
    toast(String(err?.message ?? err))
  }
}

bindSharedActions(document.body, store, toast)

document.body.addEventListener('click', (event) => {
  const button = event.target.closest('button')
  if (!button) return
  if (button.dataset.tab) view.tab = button.dataset.tab
  else if (button.dataset.viewKey) view[button.dataset.viewKey] = button.dataset.viewValue
  else if (button.dataset.openFile) return void openFile(button.dataset.openFile)
  else return
  render()
})

for (const type of ['input', 'change']) {
  document.body.addEventListener(type, (event) => {
    const key = event.target.dataset?.viewInput
    if (!key || view[key] === event.target.value) return
    view[key] = event.target.value
    renderKeepingFocus(render)
  })
}

$('btn-refresh').addEventListener('click', () => loadSnapshot(true))

// The document text is the snapshot JSON the worker wrote into matrix.sonar.json.
host()?.document?.onDidChange?.((doc) => {
  if (doc?.content?.kind !== 'text') return
  try {
    store.setSnapshot(JSON.parse(doc.content.text))
  } catch {
    // A partial write: the next change or the scan below brings a full snapshot.
  }
})

render()
loadSnapshot(false)
