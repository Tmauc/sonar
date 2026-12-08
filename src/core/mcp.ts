// MCP servers across Orca, Claude homes, Codex, Cursor, Antigravity and other harnesses:
// bindings, expected scope and leaks, editable targets, and the guarded write helpers.
import * as fs from 'node:fs'
import * as path from 'node:path'
import type {
  ActionOutcome,
  McpBinding,
  McpEntry,
  McpLeakCode,
  ScopeTag,
  SonarAlert,
  ToolTarget
} from '../protocol.ts'
import type { ClaudeHome } from './accounts.ts'
import {
  appendCodexMcpBlock,
  CODEX_BARE_NAME_PATTERN,
  parseCodexMcpServers,
  removeCodexMcpServer,
  serializeCodexMcpServer
} from './codex-toml.ts'
import type { RepoScope } from './config.ts'
import {
  isObject,
  readJsonForUpdate,
  readJsonOrNull,
  writeJsonAtomic,
  writeTextAtomic,
  type JsonObject
} from './fs-safe.ts'
import { allClaudeConfigFiles, ANTIGRAVITY_DIR, CLAUDE_SETTINGS_FILE, CODEX_DIR, CURSOR_DIR, homeDir } from './paths.ts'
import type { UsageStats } from './usage.ts'

/** Antigravity suffixes MCP folder names with an 8-hex-digit hash. */
const ANTIGRAVITY_HASH_SUFFIX = /_[0-9a-f]{8}$/i
const AUTO_APPROVE_RULE_PATTERN = /^mcp__([a-zA-Z0-9_-]+)__\*$/
const ORCA_TARGET_ID = 'orca:global'
const ANTIGRAVITY_TARGET_ID = 'antigravity:local'

export const codexConfigFile = (): string => path.join(CODEX_DIR(), 'config.toml')
export const cursorMcpFile = (): string => path.join(CURSOR_DIR(), 'mcp.json')
const antigravityMcpDir = (): string => path.join(ANTIGRAVITY_DIR(), 'mcp')

/** Read-only harnesses whose JSON config lists MCP servers under `key`. */
const EXTRA_JSON_HARNESSES = (): { harness: McpBinding['harness']; label: string; filePath: string; key: string }[] => [
  { harness: 'gemini', label: 'Gemini CLI', filePath: path.join(homeDir(), '.gemini', 'settings.json'), key: 'mcpServers' },
  { harness: 'opencode', label: 'OpenCode', filePath: path.join(homeDir(), '.config', 'opencode', 'opencode.json'), key: 'mcp' },
  { harness: 'windsurf', label: 'Windsurf', filePath: path.join(homeDir(), '.codeium', 'windsurf', 'mcp_config.json'), key: 'mcpServers' },
  { harness: 'vscode', label: 'VS Code', filePath: path.join(homeDir(), 'Library', 'Application Support', 'Code', 'User', 'mcp.json'), key: 'servers' },
  { harness: 'vscode', label: 'VS Code', filePath: path.join(homeDir(), '.vscode', 'mcp.json'), key: 'servers' }
]

export interface OrcaMcpServer {
  name: string
  transport: string
  enabledForNewWorkspaces: boolean
}

export interface McpScanInput {
  orcaServers: OrcaMcpServer[]
  claudeHomes: ClaudeHome[]
  codexScope: ScopeTag
  scopeOverrides: Record<string, ScopeTag>
  denied: Record<RepoScope, Map<string, string[]>>
  pausedNames: string[]
  usage: UsageStats
}

export interface McpScan {
  mcps: McpEntry[]
  toolTargets: ToolTarget[]
  alerts: SonarAlert[]
  leakCount: number
  deadPathCount: number
}

function inferTransport(config: unknown): string {
  if (!isObject(config)) return 'unknown'
  if (typeof config.type === 'string') return config.type
  if (typeof config.url === 'string') return 'http'
  if (typeof config.command === 'string') return 'stdio'
  return 'unknown'
}

function serversOf(data: JsonObject | null, key = 'mcpServers'): JsonObject {
  const servers = data?.[key]
  return isObject(servers) ? servers : {}
}

function listAntigravityMcps(): { name: string; dir: string; toolCount: number }[] {
  const root = antigravityMcpDir()
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => {
        const dir = path.join(root, entry.name)
        let toolCount = 0
        try {
          toolCount = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).length
        } catch {
          // Unreadable: no tool count.
        }
        return { name: entry.name.replace(ANTIGRAVITY_HASH_SUFFIX, ''), dir, toolCount }
      })
  } catch {
    return []
  }
}

function readCodexServers(): ReturnType<typeof parseCodexMcpServers> {
  try {
    return parseCodexMcpServers(fs.readFileSync(codexConfigFile(), 'utf8'))
  } catch {
    return []
  }
}

/** Expected scope: user override, else inferred from which scope's repos deny it, else shared. */
function resolveExpectedScope(name: string, input: McpScanInput): { scope: ScopeTag; overridden: boolean } {
  const override = input.scopeOverrides[name]
  if (override) return { scope: override, overridden: true }
  const deniedInWork = input.denied.work.get(name)?.length ?? 0
  const deniedInPersonal = input.denied.personal.get(name)?.length ?? 0
  if (deniedInWork > 0 && deniedInPersonal === 0) return { scope: 'personal', overridden: false }
  if (deniedInPersonal > 0 && deniedInWork === 0) return { scope: 'work', overridden: false }
  return { scope: 'shared', overridden: false }
}

/** A scoped server present in the other scope's global config leaks; local deny rules make it partial. */
function detectLeak(
  expected: ScopeTag,
  bindings: McpBinding[],
  deniedInWork: number,
  deniedInPersonal: number
): { leakStatus: McpEntry['leakStatus']; leakCode: McpLeakCode | null; leakRepoCount: number | null } {
  const inGlobal = (scope: ScopeTag) => bindings.some((b) => b.scope === scope && b.level === 'global')
  if (expected === 'personal') {
    if (bindings.some((b) => b.harness === 'orca')) return { leakStatus: 'leak', leakCode: 'orca-global', leakRepoCount: null }
    if (inGlobal('work')) {
      return deniedInWork > 0
        ? { leakStatus: 'partial', leakCode: 'personal-in-work-blocked', leakRepoCount: deniedInWork }
        : { leakStatus: 'leak', leakCode: 'personal-in-work-open', leakRepoCount: 0 }
    }
  } else if (expected === 'work' && inGlobal('personal')) {
    return deniedInPersonal > 0
      ? { leakStatus: 'partial', leakCode: 'work-in-personal-blocked', leakRepoCount: deniedInPersonal }
      : { leakStatus: 'leak', leakCode: 'work-in-personal-open', leakRepoCount: 0 }
  }
  return { leakStatus: 'ok', leakCode: null, leakRepoCount: null }
}

/** Server names with a pending OAuth login, from each Claude home's auth cache. */
function collectNeedsAuth(claudeHomes: ClaudeHome[]): Set<string> {
  const names = new Set<string>()
  for (const home of claudeHomes) {
    for (const name of Object.keys(readJsonOrNull(path.join(home.path, 'mcp-needs-auth-cache.json')) ?? {})) names.add(name)
  }
  return names
}

function readAutoApproveRules(settings: JsonObject | null): unknown[] {
  const permissions = settings?.permissions
  return isObject(permissions) && Array.isArray(permissions.allow) ? permissions.allow : []
}

/** Servers whose tools Claude runs without asking (`mcp__<name>__*` in `permissions.allow`). */
function collectAutoApproved(): Set<string> {
  const names = new Set<string>()
  for (const rule of readAutoApproveRules(readJsonOrNull(CLAUDE_SETTINGS_FILE()))) {
    const match = typeof rule === 'string' ? rule.match(AUTO_APPROVE_RULE_PATTERN) : null
    if (match) names.add(match[1])
  }
  return names
}

export function scanMcps(input: McpScanInput): McpScan {
  const alerts: SonarAlert[] = []
  const servers = new Map<string, { bindings: McpBinding[]; toolCount: number | null }>()
  const addBinding = (name: string, binding: Omit<McpBinding, 'projectPath' | 'deadPath'> & Partial<McpBinding>, toolCount: number | null = null) => {
    const entry = servers.get(name) ?? { bindings: [], toolCount: null }
    entry.bindings.push({ projectPath: null, deadPath: false, ...binding })
    entry.toolCount ??= toolCount
    servers.set(name, entry)
  }

  for (const server of input.orcaServers) {
    addBinding(server.name, { harness: 'orca', accountLabel: 'Orca', scope: 'shared', level: 'global', transport: server.transport, configPath: 'orca mcp list' })
    const expected = resolveExpectedScope(server.name, input).scope
    if (server.enabledForNewWorkspaces && (expected === 'personal' || expected === 'work')) {
      alerts.push({
        id: `orca-mcp-leak-${server.name}`,
        code: 'orca-mcp-leak',
        severity: 'danger',
        category: 'leak',
        params: { name: server.name },
        actionKind: 'mark-mcp-shared',
        actionTarget: server.name,
        command: 'orca mcp list --json'
      })
    }
  }

  let deadPathCount = 0
  for (const home of input.claudeHomes) {
    const data = readJsonOrNull(home.configFile)
    if (!data) continue
    const base = { harness: 'claude' as const, accountLabel: home.label, scope: home.scope, configPath: home.configFile }
    for (const [name, config] of Object.entries(serversOf(data))) {
      addBinding(name, { ...base, level: 'global', transport: inferTransport(config) })
    }
    for (const [projectPath, project] of Object.entries(serversOf(data, 'projects'))) {
      const deadPath = !fs.existsSync(projectPath)
      for (const [name, config] of Object.entries(serversOf(isObject(project) ? project : null))) {
        if (deadPath) deadPathCount += 1
        addBinding(name, { ...base, level: 'project', projectPath, deadPath, transport: inferTransport(config) })
      }
    }
  }
  if (deadPathCount > 0) {
    alerts.push({
      id: 'dead-project-paths',
      code: 'dead-project-paths',
      severity: 'info',
      category: 'dead-path',
      params: { count: deadPathCount },
      actionKind: 'clean-dead-paths',
      actionTarget: null,
      command: null
    })
  }

  const codexServers = readCodexServers()
  for (const server of codexServers) {
    addBinding(server.name, { harness: 'codex', accountLabel: 'Codex', scope: input.codexScope, level: 'global', transport: server.transport, configPath: codexConfigFile() })
  }
  const cursorServers = serversOf(readJsonOrNull(cursorMcpFile()))
  for (const [name, config] of Object.entries(cursorServers)) {
    addBinding(name, { harness: 'cursor', accountLabel: 'Cursor', scope: 'shared', level: 'global', transport: inferTransport(config), configPath: cursorMcpFile() })
  }
  const antigravityMcps = listAntigravityMcps()
  for (const mcp of antigravityMcps) {
    addBinding(mcp.name, { harness: 'antigravity', accountLabel: 'Antigravity', scope: 'shared', level: 'global', transport: 'mcp', configPath: mcp.dir }, mcp.toolCount)
  }
  for (const extra of EXTRA_JSON_HARNESSES()) {
    for (const [name, config] of Object.entries(serversOf(readJsonOrNull(extra.filePath), extra.key))) {
      addBinding(name, { harness: extra.harness, accountLabel: extra.label, scope: 'shared', level: 'global', transport: inferTransport(config), configPath: extra.filePath })
    }
  }
  // Paused servers have no binding left; keep them listed so they can be resumed.
  for (const name of input.pausedNames) if (!servers.has(name)) servers.set(name, { bindings: [], toolCount: null })

  const needsAuth = collectNeedsAuth(input.claudeHomes)
  const autoApproved = collectAutoApproved()
  const paused = new Set(input.pausedNames)
  let leakCount = 0
  const mcps: McpEntry[] = Array.from(servers.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, { bindings, toolCount }]) => {
      const { scope: expectedScope, overridden: scopeOverridden } = resolveExpectedScope(name, input)
      const deniedInWorkRepos = input.denied.work.get(name) ?? []
      const deniedInPersonalRepos = input.denied.personal.get(name) ?? []
      const leak = detectLeak(expectedScope, bindings, deniedInWorkRepos.length, deniedInPersonalRepos.length)
      if (leak.leakStatus === 'leak') leakCount += 1
      const usage = input.usage.mcpCalls.get(name)
      return {
        name,
        expectedScope,
        scopeOverridden,
        bindings,
        deniedInWorkRepos,
        deniedInPersonalRepos,
        ...leak,
        calls30d: usage?.count ?? 0,
        lastUsedAt: usage ? new Date(usage.lastAt).toISOString() : null,
        toolCount,
        needsAuth: needsAuth.has(name),
        paused: paused.has(name),
        autoApproved: autoApproved.has(name)
      }
    })

  const toolTargets: ToolTarget[] = [
    {
      id: ORCA_TARGET_ID,
      label: 'Orca',
      harness: 'orca',
      scope: 'shared',
      configPath: 'orca mcp list',
      activeMcps: input.orcaServers.map((s) => s.name).sort(),
      readonly: true
    }
  ]
  for (const home of input.claudeHomes) {
    if (home.orphan) continue
    toolTargets.push({
      id: `claude:${home.configFile}`,
      label: home.label,
      harness: 'claude',
      scope: home.scope,
      configPath: home.configFile,
      activeMcps: Object.keys(serversOf(readJsonOrNull(home.configFile))).sort(),
      readonly: false
    })
  }
  if (fs.existsSync(CURSOR_DIR())) {
    toolTargets.push({ id: `cursor:${cursorMcpFile()}`, label: 'Cursor', harness: 'cursor', scope: 'shared', configPath: cursorMcpFile(), activeMcps: Object.keys(cursorServers).sort(), readonly: false })
  }
  if (fs.existsSync(codexConfigFile())) {
    toolTargets.push({ id: `codex:${codexConfigFile()}`, label: 'Codex', harness: 'codex', scope: input.codexScope, configPath: codexConfigFile(), activeMcps: codexServers.map((s) => s.name).sort(), readonly: false })
  }
  if (fs.existsSync(antigravityMcpDir())) {
    toolTargets.push({ id: ANTIGRAVITY_TARGET_ID, label: 'Antigravity', harness: 'antigravity', scope: 'shared', configPath: antigravityMcpDir(), activeMcps: antigravityMcps.map((m) => m.name).sort(), readonly: true })
  }

  return { mcps, toolTargets, alerts, leakCount, deadPathCount }
}

/** First JSON config of `name` in any Claude config or Cursor, to copy into another target. */
export function findReusableMcpConfig(name: string): JsonObject | null {
  for (const file of [...allClaudeConfigFiles(), cursorMcpFile()]) {
    const config = serversOf(readJsonOrNull(file))[name]
    if (isObject(config)) return config
  }
  return null
}

/** What a disable removed, so a later enable can put it back exactly. */
export interface RemovedMcp {
  config: JsonObject | null
  codexBlock: string | null
}

export interface McpToggleResult {
  outcome: ActionOutcome
  removed: RemovedMcp | null
}

const toggled = (code: ActionOutcome['code'], params: ActionOutcome['params'], removed: RemovedMcp | null = null, ok = true): McpToggleResult => ({
  outcome: { ok, code, params },
  removed
})

/**
 * Enables or disables `name` in one editable target (a Claude config, Cursor's mcp.json or Codex's
 * config.toml). `restore` is what an earlier disable removed; without it, enabling copies the
 * first config found in another harness. Every write keeps a timestamped backup.
 */
export function setToolMcp(target: ToolTarget, name: string, enable: boolean, restore: RemovedMcp | null): McpToggleResult {
  const params = { mcp: name, target: target.label }
  if (target.readonly) return toggled('target-not-found', params, null, false)

  if (target.harness === 'codex') {
    if (!fs.existsSync(target.configPath)) return toggled('target-not-found', params, null, false)
    const toml = fs.readFileSync(target.configPath, 'utf8')
    const { text, removedBlock } = removeCodexMcpServer(toml, name)
    if (!enable) {
      if (!removedBlock) return toggled('mcp-already-disabled', params)
      writeTextAtomic(target.configPath, text, { backup: true })
      return toggled('mcp-disabled', params, { config: null, codexBlock: removedBlock })
    }
    let block = restore?.codexBlock ?? null
    if (!block) {
      if (!CODEX_BARE_NAME_PATTERN.test(name)) return toggled('mcp-name-unsupported', params, null, false)
      const config = restore?.config ?? findReusableMcpConfig(name)
      block = config ? serializeCodexMcpServer(name, config) : null
    }
    if (!block) return toggled('mcp-config-missing', params, null, false)
    writeTextAtomic(target.configPath, appendCodexMcpBlock(text, block), { backup: true })
    return toggled('mcp-enabled', params)
  }

  const data = readJsonForUpdate(target.configPath)
  const servers = { ...serversOf(data) }
  if (!enable) {
    const previous = servers[name]
    if (previous === undefined) return toggled('mcp-already-disabled', params)
    delete servers[name]
    writeJsonAtomic(target.configPath, { ...data, mcpServers: servers }, { backup: true })
    return toggled('mcp-disabled', params, { config: isObject(previous) ? previous : null, codexBlock: null })
  }
  const config = restore?.config ?? findReusableMcpConfig(name)
  if (!config) return toggled('mcp-config-missing', params, null, false)
  writeJsonAtomic(target.configPath, { ...data, mcpServers: { ...servers, [name]: config } }, { backup: true })
  return toggled('mcp-enabled', params)
}

/** Adds or removes the `mcp__<name>__*` auto-approve rule in `~/.claude/settings.json`. */
export function setClaudeMcpAutoApprove(name: string, autoApprove: boolean): ActionOutcome {
  const file = CLAUDE_SETTINGS_FILE()
  const settings = readJsonForUpdate(file)
  const rule = `mcp__${name}__*`
  const allow = readAutoApproveRules(settings).filter((item) => item !== rule)
  if (autoApprove) allow.push(rule)
  const permissions = isObject(settings.permissions) ? settings.permissions : {}
  writeJsonAtomic(file, { ...settings, permissions: { ...permissions, allow } }, { backup: true })
  return { ok: true, code: autoApprove ? 'mcp-auto-approve-on' : 'mcp-auto-approve-off', params: { mcp: name, rule } }
}

/** Removes `projects` entries whose folder no longer exists from every Claude config. */
export function cleanDeadProjectPaths(): ActionOutcome {
  let removed = 0
  let files = 0
  for (const file of allClaudeConfigFiles()) {
    if (!fs.existsSync(file)) continue
    const data = readJsonForUpdate(file)
    if (!isObject(data.projects)) continue
    const projects = { ...data.projects }
    const dead = Object.keys(projects).filter((projectPath) => !fs.existsSync(projectPath))
    if (dead.length === 0) continue
    for (const projectPath of dead) delete projects[projectPath]
    writeJsonAtomic(file, { ...data, projects }, { backup: true })
    removed += dead.length
    files += 1
  }
  return { ok: true, code: 'dead-paths-cleaned', params: { removed, files } }
}
