// Where the harnesses Sonar inspects keep their state. Everything is resolved from the
// current user's home directory at call time so tests can point HOME at a fixture.
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

export function homeDir(): string {
  return process.env.HOME || os.homedir()
}

/** `~/x` → `<home>/x`; anything else is returned unchanged. */
export function expandHome(p: string): string {
  return p === '~' ? homeDir() : p.startsWith('~/') ? path.join(homeDir(), p.slice(2)) : p
}

/** `<home>/x` → `~/x`, for display only. */
export function shortenPath(p: string): string {
  const home = homeDir()
  return p.startsWith(home + path.sep) ? '~/' + p.slice(home.length + 1) : p
}

/** True when `child` is `parent` itself or lies inside it (both resolved, no `..` escapes). */
export function isInside(child: string, parent: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

export function orcaClaudeProfilesRoot(): string {
  return path.join(homeDir(), 'Library', 'Application Support', 'orca', 'claude-profiles')
}

/** Every Orca-managed Claude profile folder name, registered or not. */
export function listOrcaClaudeProfileIds(): string[] {
  try {
    return fs.readdirSync(orcaClaudeProfilesRoot())
  } catch {
    return []
  }
}

export function orcaClaudeProfileHome(profileId: string): string {
  return path.join(orcaClaudeProfilesRoot(), profileId, 'home')
}

/** The system Claude config plus the one inside every Orca-managed profile home. */
export function allClaudeConfigFiles(): string[] {
  return [
    path.join(homeDir(), '.claude.json'),
    ...listOrcaClaudeProfileIds().map((id) => path.join(orcaClaudeProfileHome(id), '.claude.json'))
  ]
}

/** Every Claude home (`~/.claude` and each Orca profile home) that exists on disk. */
export function allClaudeHomes(): string[] {
  return [path.join(homeDir(), '.claude'), ...listOrcaClaudeProfileIds().map(orcaClaudeProfileHome)].filter(
    (dir) => fs.existsSync(dir)
  )
}

export const CODEX_DIR = (): string => path.join(homeDir(), '.codex')
export const CURSOR_DIR = (): string => path.join(homeDir(), '.cursor')
export const ANTIGRAVITY_DIR = (): string => path.join(homeDir(), '.gemini', 'antigravity-cli')
export const SHARED_SKILLS_DIR = (): string => path.join(homeDir(), '.agents', 'skills')
export const SONAR_DIR = (): string => path.join(homeDir(), '.sonar')
export const PAUSED_SKILLS_DIR = (): string => path.join(SONAR_DIR(), 'paused-skills')
export const CLAUDE_SETTINGS_FILE = (): string => path.join(homeDir(), '.claude', 'settings.json')
