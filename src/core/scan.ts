// One read-only pass over every harness, producing the snapshot the panel and the matrix show.
// Never reads or returns secrets: only names, paths, counts and the account metadata Orca lists.
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { ActiveSessionGuard, PluginEntry, ScopeTag, SkillEntry, SonarAlert, SonarSnapshot } from '../protocol.ts'
import { collectAccounts } from './accounts.ts'
import { readSonarConfig } from './config.ts'
import { isObject, type JsonObject } from './fs-safe.ts'
import { scanMcps, type OrcaMcpServer } from './mcp.ts'
import { runOrcaJson } from './orca-cli.ts'
import { readDeniedMcps, scanHiddenWorktrees, scanScopeCoverage } from './repos.ts'
import { listRepoSkillStates, listSkillTargets, scanSkills } from './skills.ts'
import { scanUsage } from './usage.ts'
import { shortenPath } from './paths.ts'

/** Repos listed per scope root in an alert before "…". */
const ALERT_REPO_PREVIEW = 4

export interface ScanOptions {
  guard: ActiveSessionGuard
  scopeOverrides: Record<string, ScopeTag>
  pausedMcpNames: string[]
  pausedSkillNames: string[]
}

function listOf(data: JsonObject | null, key: string): JsonObject[] {
  const value = data?.[key]
  return Array.isArray(value) ? value.filter(isObject) : []
}

function orcaMcpServers(data: JsonObject | null): OrcaMcpServer[] {
  return listOf(data, 'servers')
    .map((s) => ({ name: String(s.name ?? ''), transport: String(s.transport ?? 'unknown'), enabledForNewWorkspaces: Boolean(s.enabledForNewWorkspaces) }))
    .filter((s) => s.name)
}

function harnessOfLabel(label: string): PluginEntry['harness'] {
  const lower = label.toLowerCase()
  if (lower.includes('antigravity')) return 'antigravity'
  if (lower.includes('codex')) return 'codex'
  if (lower.includes('cursor')) return 'cursor'
  return 'claude'
}

/** Orca plugins, plus one entry per external plugin that ships skills. */
function collectPlugins(data: JsonObject | null, skills: SkillEntry[]): PluginEntry[] {
  const plugins: PluginEntry[] = listOf(data, 'plugins').map((p) => ({
    id: String(p.pluginKey ?? p.name ?? ''),
    name: String(p.name ?? p.pluginKey ?? ''),
    harness: 'orca',
    version: String(p.version ?? ''),
    status: String(p.status ?? 'unknown'),
    official: Boolean(p.official),
    bundled: Boolean(p.bundled)
  }))
  const externalLabels = new Set(skills.filter((s) => s.sourceKind === 'plugin').map((s) => s.sourceLabel))
  for (const label of externalLabels) {
    const harness = harnessOfLabel(label)
    plugins.push({ id: `${harness}:${label}`, name: label, harness, version: 'installed', status: 'active', official: false, bundled: false })
  }
  return plugins
}

function byFolderName(a: string, b: string): number {
  return path.basename(a).localeCompare(path.basename(b))
}

export async function runSonarScan(options: ScanOptions): Promise<SonarSnapshot> {
  const startedAt = Date.now()
  const config = readSonarConfig()
  const [accountData, mcpData, skillsData, pluginsData, reposData] = await Promise.all([
    runOrcaJson<JsonObject>(['account', 'list']),
    runOrcaJson<JsonObject>(['mcp', 'list']),
    runOrcaJson<JsonObject>(['skills', 'installed']),
    runOrcaJson<JsonObject>(['plugin', 'list']),
    runOrcaJson<JsonObject>(['repo', 'list'])
  ])
  const registeredRepos = listOf(reposData, 'repos')
    .filter((r) => r.kind === 'git' && typeof r.path === 'string' && fs.existsSync(r.path))
    .map((r) => String(r.path))
    .sort(byFolderName)

  const { accounts, claudeHomes, alerts: accountAlerts } = collectAccounts(accountData, config)
  const alerts: SonarAlert[] = [...accountAlerts]
  const usage = scanUsage(claudeHomes.map((h) => h.path))
  const scope = scanScopeCoverage(config)

  const hiddenWorktrees = scanHiddenWorktrees(Array.from(new Set([...registeredRepos, ...scope.repos])))
  if (hiddenWorktrees.length > 0) {
    alerts.push({
      id: 'hidden-worktrees',
      code: 'hidden-worktrees',
      severity: 'warning',
      category: 'worktree',
      params: {
        count: hiddenWorktrees.length,
        agents: Array.from(new Set(hiddenWorktrees.map((w) => w.agent))).join(', '),
        repos: Array.from(new Set(hiddenWorktrees.map((w) => w.repoName))).slice(0, ALERT_REPO_PREVIEW).join(', ')
      },
      actionKind: 'trash-hidden-worktrees',
      actionTarget: null,
      command: null
    })
  }
  for (const coverage of scope.coverage) {
    if (coverage.missingRepos.length === 0) continue
    const names = coverage.missingRepos.slice(0, ALERT_REPO_PREVIEW).map((p) => path.basename(p))
    alerts.push({
      id: `scope-missing-${coverage.scope}-${coverage.rootPath}`,
      code: 'scope-missing',
      severity: 'warning',
      category: 'leak',
      params: {
        count: coverage.missingRepos.length,
        scope: coverage.scope,
        label: coverage.label,
        repos: names.join(', ') + (coverage.missingRepos.length > ALERT_REPO_PREVIEW ? '…' : '')
      },
      actionKind: config.scopeScript ? 'run-mcp-scope' : null,
      actionTarget: null,
      command: config.scopeScript ? shortenPath(config.scopeScript) : null
    })
  }

  const codexScope = accounts.find((a) => a.provider === 'codex')?.scope ?? 'unknown'
  const mcp = scanMcps({
    orcaServers: orcaMcpServers(mcpData),
    claudeHomes,
    codexScope,
    scopeOverrides: options.scopeOverrides,
    denied: scope.denied,
    pausedNames: options.pausedMcpNames,
    usage
  })
  alerts.push(...mcp.alerts)
  const skill = scanSkills({ orcaSkills: listOf(skillsData, 'skills'), claudeHomes, pausedNames: options.pausedSkillNames, usage })
  alerts.push(...skill.alerts)
  const plugins = collectPlugins(pluginsData, skill.skills)

  return {
    generatedAt: Date.now(),
    durationMs: Date.now() - startedAt,
    hasScopeScript: config.scopeScript !== null,
    detectedHarnesses: Array.from(
      new Set(['orca', ...accounts.filter((a) => !a.orphan).map((a) => a.provider), ...mcp.mcps.flatMap((m) => m.bindings.map((b) => b.harness))])
    ),
    guard: options.guard,
    alerts,
    accounts,
    mcps: mcp.mcps,
    skills: skill.skills,
    plugins,
    scopeCoverage: scope.coverage,
    hiddenWorktrees,
    repoStates: registeredRepos.map((repoPath) => ({
      path: repoPath,
      shortPath: shortenPath(repoPath),
      name: path.basename(repoPath),
      deniedMcps: readDeniedMcps(repoPath)
    })),
    toolTargets: mcp.toolTargets,
    skillTargets: listSkillTargets(claudeHomes),
    repoSkillStates: listRepoSkillStates(registeredRepos),
    summary: {
      accountCount: accounts.filter((a) => !a.orphan).length,
      orphanAccountCount: accounts.filter((a) => a.orphan).length,
      mcpCount: mcp.mcps.length,
      leakCount: mcp.leakCount,
      deadPathCount: mcp.deadPathCount,
      hiddenWorktreeCount: hiddenWorktrees.length,
      skillCount: skill.skills.length,
      uniqueSkillCount: skill.uniqueSkillCount,
      duplicateSkillNames: skill.duplicateSkillNames,
      zombieSkillCount: skill.skills.filter((s) => s.calls30d === 0).length,
      totalSkillTokens: skill.skills.reduce((total, s) => total + s.estTokens, 0),
      pluginCount: plugins.length
    }
  }
}
