// Git repositories: discovery under the configured scope roots, per-repo MCP deny rules
// (`.claude/settings.local.json`), scope coverage, and leftover hidden agent worktrees.
import { execFile } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { promisify } from 'node:util'
import type { ActionOutcome, HiddenWorktreeEntry, ScopeCoverage } from '../protocol.ts'
import type { RepoScope, SonarConfig } from './config.ts'
import { addGitExclude, isObject, moveToTrash, readJsonForUpdate, readJsonOrNull, writeJsonAtomic } from './fs-safe.ts'
import { homeDir, shortenPath } from './paths.ts'

const execFileAsync = promisify(execFile)

const REPO_SEARCH_MAX_DEPTH = 4
const REPO_SEARCH_SKIPPED_DIRS: ReadonlySet<string> = new Set(['node_modules', 'vendor', 'dist', 'build'])
/** Dot folders that never hold agent worktrees Sonar may clean. */
const WORKTREE_SKIPPED_DOT_DIRS: ReadonlySet<string> = new Set(['.git', '.orca'])
const REPO_LOCAL_SETTINGS = path.join('.claude', 'settings.local.json')
const SCOPE_SCRIPT_TIMEOUT_MS = 20_000
const GIT_TIMEOUT_MS = 10_000

export function repoLocalSettingsFile(repoPath: string): string {
  return path.join(repoPath, REPO_LOCAL_SETTINGS)
}

export function isGitRepo(dir: string): boolean {
  return fs.existsSync(path.join(dir, '.git'))
}

/** Git repositories under `root`, not descending into a repository once found. */
export function findGitRepos(root: string, maxDepth = REPO_SEARCH_MAX_DEPTH): string[] {
  const repos: string[] = []
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    if (entries.some((e) => e.name === '.git')) {
      repos.push(dir)
      return
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.') && !REPO_SEARCH_SKIPPED_DIRS.has(entry.name)) {
        walk(path.join(dir, entry.name), depth + 1)
      }
    }
  }
  walk(root, 0)
  return repos
}

function deniedServerName(rule: unknown): string | null {
  return isObject(rule) && typeof rule.serverName === 'string' ? rule.serverName : null
}

/** MCP server names a repository denies through `deniedMcpServers`. */
export function readDeniedMcps(repoPath: string): string[] {
  const rules = readJsonOrNull(repoLocalSettingsFile(repoPath))?.deniedMcpServers
  return Array.isArray(rules) ? rules.map(deniedServerName).filter((name): name is string => name !== null) : []
}

export interface ScopeCoverageScan {
  coverage: ScopeCoverage[]
  /** MCP name → short paths of the repos of that scope that deny it. */
  denied: Record<RepoScope, Map<string, string[]>>
  /** Every repository found under the scope roots. */
  repos: string[]
}

export function scanScopeCoverage(config: SonarConfig): ScopeCoverageScan {
  const denied: ScopeCoverageScan['denied'] = { work: new Map(), personal: new Map() }
  const coverage: ScopeCoverage[] = []
  const allRepos: string[] = []
  for (const scope of ['work', 'personal'] as const) {
    for (const rootPath of config.scopeRoots[scope]) {
      const repos = findGitRepos(rootPath)
      allRepos.push(...repos)
      const missingRepos: string[] = []
      for (const repo of repos) {
        const deniedMcps = readDeniedMcps(repo)
        if (deniedMcps.length === 0) {
          missingRepos.push(repo)
          continue
        }
        for (const name of deniedMcps) {
          denied[scope].set(name, [...(denied[scope].get(name) ?? []), shortenPath(repo)])
        }
      }
      coverage.push({
        scope,
        label: path.basename(rootPath),
        rootPath,
        totalRepos: repos.length,
        coveredRepos: repos.length - missingRepos.length,
        missingRepos
      })
    }
  }
  return { coverage, denied, repos: allRepos }
}

/** Runs the user's configured scope script (see `scopeScript` in the Sonar config). */
export async function runScopeScript(scriptPath: string | null): Promise<ActionOutcome> {
  if (!scriptPath || !fs.existsSync(scriptPath)) {
    return { ok: false, code: 'scope-script-missing', params: { path: scriptPath ?? '' } }
  }
  const [command, args] = scriptPath.endsWith('.py') ? ['python3', [scriptPath]] : [scriptPath, []]
  try {
    const { stdout, stderr } = await execFileAsync(command, args, { timeout: SCOPE_SCRIPT_TIMEOUT_MS })
    return { ok: true, code: 'scope-script-done', params: { output: `${stdout}${stderr}`.trim() } }
  } catch (err) {
    return { ok: false, code: 'scope-script-failed', params: { output: err instanceof Error ? err.message : String(err) } }
  }
}

/** Allows (removes the deny rule) or blocks an MCP server in one repository. */
export function setRepoMcpAccess(repoPath: string, mcpName: string, allow: boolean): ActionOutcome {
  if (!isGitRepo(repoPath)) return { ok: false, code: 'repo-not-found', params: { repo: repoPath } }
  const settingsFile = repoLocalSettingsFile(repoPath)
  const settings = readJsonForUpdate(settingsFile)
  const rules = Array.isArray(settings.deniedMcpServers) ? settings.deniedMcpServers : []
  const kept = rules.filter((rule) => deniedServerName(rule) !== mcpName)
  settings.deniedMcpServers = allow ? kept : [...kept, { serverName: mcpName }]
  // No backup: it would land inside the repository; the change is a one-line toggle.
  writeJsonAtomic(settingsFile, settings, { backup: false })
  addGitExclude(repoPath, REPO_LOCAL_SETTINGS)
  const params = { mcp: mcpName, repo: path.basename(repoPath) }
  return { ok: true, code: allow ? 'repo-mcp-allowed' : 'repo-mcp-blocked', params }
}

/** `<parent>/.<tool>/worktrees/<name>` folders: in each repository and directly under the home folder. */
export function scanHiddenWorktrees(repoPaths: string[]): HiddenWorktreeEntry[] {
  const found = new Map<string, HiddenWorktreeEntry>()
  const collect = (parent: string, repoPath: (worktreesDir: string) => string, repoName: (entry: string) => string) => {
    let dotDirs: fs.Dirent[]
    try {
      dotDirs = fs.readdirSync(parent, { withFileTypes: true })
    } catch {
      return
    }
    for (const dotDir of dotDirs) {
      if (!dotDir.isDirectory() || !dotDir.name.startsWith('.') || WORKTREE_SKIPPED_DOT_DIRS.has(dotDir.name)) continue
      const worktreesDir = path.join(parent, dotDir.name, 'worktrees')
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(worktreesDir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        const worktree = path.resolve(worktreesDir, entry.name)
        if (!entry.isDirectory() || found.has(worktree)) continue
        found.set(worktree, {
          path: worktree,
          repoPath: repoPath(worktreesDir),
          repoName: repoName(entry.name),
          agent: dotDir.name.slice(1)
        })
      }
    }
  }
  for (const repo of repoPaths) collect(repo, () => repo, () => path.basename(repo))
  collect(homeDir(), (worktreesDir) => worktreesDir, (entry) => entry)
  return Array.from(found.values())
}

function isHiddenWorktreePath(p: string): boolean {
  const parts = p.split(path.sep)
  const n = parts.length
  return n >= 3 && parts[n - 2] === 'worktrees' && parts[n - 3].startsWith('.') && !WORKTREE_SKIPPED_DOT_DIRS.has(parts[n - 3])
}

/**
 * Moves the given hidden worktrees to the Trash, skipping any path Orca still uses as a
 * workspace, then runs `git worktree prune` in their repositories.
 */
export async function trashHiddenWorktrees(
  worktrees: HiddenWorktreeEntry[],
  protectedPaths: ReadonlySet<string>
): Promise<ActionOutcome> {
  const reposToPrune = new Set<string>()
  let moved = 0
  for (const worktree of worktrees) {
    const target = path.resolve(worktree.path)
    if (protectedPaths.has(target) || !isHiddenWorktreePath(target) || !fs.existsSync(target)) continue
    moveToTrash(target, `worktree-${worktree.agent}`)
    moved += 1
    if (isGitRepo(worktree.repoPath)) reposToPrune.add(worktree.repoPath)
  }
  let pruned = 0
  for (const repo of reposToPrune) {
    try {
      await execFileAsync('git', ['-C', repo, 'worktree', 'prune'], { timeout: GIT_TIMEOUT_MS })
      pruned += 1
    } catch {
      // Stale metadata only costs a `git worktree list` line; the folder is already in the Trash.
    }
  }
  return { ok: true, code: 'worktrees-trashed', params: { moved, pruned } }
}
