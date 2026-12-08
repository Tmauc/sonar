// Shared by the sidebar panel and the matrix editor: language, escaping, icons, labels, toasts,
// and one delegated handler for every button that calls the worker.
// Orca defines `window.orca` before any plugin script runs; this module only reads it.
import { MESSAGES } from './i18n.js'

const ACTION_TIMEOUT_MS = 60_000
const SCAN_TIMEOUT_MS = 45_000
const TOAST_DURATION_MS = 3500
/** Requests that only touch Sonar's storage or a repo's next session: the write guard does not apply. */
const UNGUARDED_REQUESTS = new Set(['sonar.setMcpScope', 'sonar.toggleRepoMcp'])

export const host = () => window.orca

/** French when Orca's UI language is French, English otherwise. Read on every call: it can arrive late. */
export function lang() {
  return String(host()?.locale ?? '').toLowerCase().startsWith('fr') ? 'fr' : 'en'
}

export const t = () => MESSAGES[lang()]

export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** A JSON payload safe to put in an HTML attribute. */
export const attrJson = (value) => esc(JSON.stringify(value ?? null))

export function formatDate(timestamp) {
  return new Date(timestamp).toLocaleString(lang() === 'fr' ? 'fr-FR' : 'en-US')
}

const PROVIDER_LABELS = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  cursor: 'Cursor',
  orca: 'Orca',
  gemini: 'Gemini CLI',
  opencode: 'OpenCode',
  windsurf: 'Windsurf',
  vscode: 'VS Code'
}

export function providerLabel(provider) {
  return provider === 'shared' ? t().scope.shared : (PROVIDER_LABELS[provider] ?? provider)
}

const PROVIDER_GLYPHS = {
  claude: '<path d="M12 2v20M2 12h20M4.9 4.9l14.2 14.2M19.1 4.9L4.9 19.1"/>',
  codex: '<path d="M12 2l9 5v10l-9 5-9-5V7z"/><circle cx="12" cy="12" r="3"/>',
  antigravity: '<path d="M12 2l2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6z"/>',
  cursor: '<path d="M5 3l14 9-6 1.5L10.5 20z"/>',
  shared: '<circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  orca: '<path d="M3 16c4-9 10-12 16-11-2 4-2 8 1 11-5 1-11 1-17 0z"/>'
}

export function providerIcon(provider, small = false) {
  const key = PROVIDER_GLYPHS[provider] ? provider : 'orca'
  const size = small ? 10 : 12
  return `<span class="prov-ico ${small ? 'sm' : ''} prov-${key}" aria-hidden="true"><svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${PROVIDER_GLYPHS[key]}</svg></span>`
}

const ICON_PATHS = {
  trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  play: '<path d="M7 4l13 8-13 8z"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  shieldCheck: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="M21 2l-9.6 9.6"/><path d="M15.5 7.5l3 3L22 7l-3-3"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'
}

export function icon(name, size = 13) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name]}</svg>`
}

export function pill(text, tone, title = '') {
  return `<span class="pill pill-${tone}"${title ? ` title="${esc(title)}"` : ''}>${esc(text)}</span>`
}

export function scopeTone(scope) {
  return { work: 'accent', personal: 'ok', shared: 'muted' }[scope] ?? 'warn'
}

export function scopePill(account) {
  const m = t()
  if (account.orphan) return pill(m.orphan, 'danger')
  const label = account.scope === 'work' && account.orgName ? `${m.scope.work} · ${account.orgName}` : m.scope[account.scope]
  return pill(label, scopeTone(account.scope))
}

export function leakStatusPill(mcp) {
  const m = t()
  return pill(m.status[mcp.leakStatus], { leak: 'danger', partial: 'warn', ok: 'ok' }[mcp.leakStatus])
}

export function leakText(mcp) {
  const message = mcp.leakCode ? t().leak[mcp.leakCode] : ''
  return typeof message === 'function' ? message(mcp) : (message ?? '')
}

export function alertTitle(alert) {
  return t().alertTitle[alert.code]?.(alert.params) ?? alert.code
}

export function alertDetail(alert) {
  return t().alertDetail[alert.code]?.(alert.params) ?? ''
}

export const severityTone = (severity) => ({ danger: 'danger', warning: 'warn' })[severity] ?? 'accent'

/** The worker request each alert action runs. */
export function alertRequest(alert) {
  const target = alert.actionTarget
  switch (alert.actionKind) {
    case 'run-mcp-scope':
      return { name: 'sonar.runMcpScope', input: null }
    case 'clean-dead-paths':
      return { name: 'sonar.cleanDeadPaths', input: null }
    case 'trash-orphan':
      return { name: 'sonar.trashOrphanProfile', input: { profileId: target } }
    case 'trash-hidden-worktrees':
      return { name: 'sonar.trashHiddenWorktrees', input: null }
    case 'purge-skill-trash':
      return { name: 'sonar.purgeSkillTrash', input: null }
    case 'mark-mcp-shared':
      return { name: 'sonar.setMcpScope', input: { name: target, scope: 'shared' } }
    default:
      return null
  }
}

/** The translated message for an action result from the worker. */
export function resultMessage(result) {
  const message = t().result[result?.code]
  if (typeof message === 'function') return message(result.params ?? {})
  return message ?? String(result?.code ?? '')
}

export function quotaTone(percent) {
  if (percent === null || percent === undefined) return 'accent'
  if (percent >= 85) return 'danger'
  if (percent >= 65) return 'warn'
  return 'ok'
}

export function progressBar(percent, tone) {
  const width = Math.max(0, Math.min(100, Number(percent) || 0))
  return `<span class="bar-track"><span class="bar-fill bar-${tone}" style="width:${width}%"></span></span>`
}

export function createToast(element) {
  let timer = null
  return (message) => {
    element.textContent = message
    element.classList.remove('hidden')
    clearTimeout(timer)
    timer = setTimeout(() => element.classList.add('hidden'), TOAST_DURATION_MS)
  }
}

export async function copyToClipboard(text, toast) {
  try {
    await navigator.clipboard.writeText(text)
    toast(t().copied)
  } catch {
    toast(text)
  }
}

export function requestSnapshot(force) {
  return host().plugin.request('sonar.getSnapshot', { force: Boolean(force) }, { timeoutMs: SCAN_TIMEOUT_MS })
}

/**
 * The state both frames share: the latest snapshot and the one action in flight. `busyKey` lives
 * here, outside rendering, so the spinner survives the re-renders `sonar.updated` triggers.
 */
export function createStore(render) {
  const store = { snapshot: null, busyKey: null }
  store.isBusy = (key) => store.busyKey === key
  /** Disabled attribute for a button that calls `requestName`. */
  store.disabledFor = (requestName) => {
    const locked = store.snapshot?.guard.locked && !UNGUARDED_REQUESTS.has(requestName)
    return store.busyKey || locked ? `disabled${locked ? ` title="${esc(t().guardBlockedTip)}"` : ''}` : ''
  }
  store.setSnapshot = (snapshot) => {
    if (snapshot) store.snapshot = snapshot
    render()
  }
  host()?.plugin?.on?.('sonar.updated', (snapshot) => store.setSnapshot(snapshot))
  return store
}

/** Markup for a button that calls the worker; shows a spinner while that very call runs. */
export function actionButton(store, { request, input, label, className = '', title = '', content = '', pressed = null }) {
  const key = `${request}:${JSON.stringify(input ?? null)}`
  const body = store.isBusy(key) ? `<span class="spinner" aria-hidden="true"></span>${content ? '' : esc(t().running)}` : content || esc(label)
  const titleAttr = title ? ` title="${esc(title)}"` : ''
  const pressedAttr = pressed === null ? '' : ` aria-pressed="${Boolean(pressed)}"`
  return `<button type="button" class="${esc(className)}" data-request="${esc(request)}" data-input="${attrJson(input)}" aria-label="${esc(label)}"${titleAttr}${pressedAttr} ${store.disabledFor(request)}>${body}</button>`
}

/** One click handler for `data-request` (worker actions) and `data-copy` (clipboard) buttons. */
export function bindSharedActions(root, store, toast) {
  root.addEventListener('click', async (event) => {
    const button = event.target.closest('button')
    if (!button || button.disabled) return
    if (button.dataset.copy !== undefined) {
      copyToClipboard(button.dataset.copy, toast)
      return
    }
    const request = button.dataset.request
    if (!request || store.busyKey) return
    const input = JSON.parse(button.dataset.input || 'null')
    store.busyKey = `${request}:${JSON.stringify(input)}`
    store.setSnapshot(null)
    try {
      const result = await host().plugin.request(request, input, { timeoutMs: ACTION_TIMEOUT_MS })
      store.busyKey = null
      toast(resultMessage(result))
      store.setSnapshot(result?.snapshot ?? null)
    } catch (err) {
      store.busyKey = null
      toast(String(err?.message ?? err))
      store.setSnapshot(null)
    }
  })
}

/** Re-renders while keeping focus and caret in the field being typed in. */
export function renderKeepingFocus(render) {
  const active = document.activeElement
  const focusedId = active?.id && active.tagName === 'INPUT' ? active.id : null
  const caret = focusedId ? active.selectionStart : null
  render()
  if (!focusedId) return
  const next = document.getElementById(focusedId)
  next?.focus()
  if (caret !== null) next?.setSelectionRange(caret, caret)
}
