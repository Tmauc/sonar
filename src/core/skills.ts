// Skills: the local SKILL.md index, duplicates, editable skill folders per tool and per repo,
// and the guarded helpers that link, unlink, pause, resume and delete them.
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { ActionOutcome, RepoSkillState, SkillEntry, SkillTarget, SonarAlert } from '../protocol.ts'
import type { ClaudeHome } from './accounts.ts'
import { addGitExclude, moveToTrash, type JsonObject } from './fs-safe.ts'
import {
  allClaudeHomes,
  ANTIGRAVITY_DIR,
  CODEX_DIR,
  CURSOR_DIR,
  expandHome,
  homeDir,
  isInside,
  PAUSED_SKILLS_DIR,
  SHARED_SKILLS_DIR,
  shortenPath
} from './paths.ts'
import type { UsageStats } from './usage.ts'

const SKILL_FILE = 'SKILL.md'
const SKILL_HEADER_BYTES = 500
const SKILL_NAME_PATTERN = /^name:\s*["']?([^"'\r\n]+)["']?/m
/** Folders owned by a sync service, a plugin or the harness itself: never modified by Sonar. */
const MANAGED_PATH_PATTERN = /\/(synced|\.system|builtin|plugins)\//
const SKILL_TRASH_FOLDER = '.trash'
const SKILL_INDEX_MAX_DEPTH = 4
const PLUGIN_INDEX_MAX_DEPTH = 5
const DESCRIPTION_MAX_LENGTH = 240
const CHARS_PER_TOKEN = 4
const REPO_SKILL_DIRS = [path.join('.claude', 'skills'), path.join('.agents', 'skills')]

/** Where a paused skill was active; stored as-is under `sonar.skillPaused.v1`. */
export interface PausedSkillRecord {
  slug: string
  targetDirs: string[]
  originalRealDir: string | null
}

interface SkillLocation {
  filePath: string
  isSymlink: boolean
  rootHint: string
}

export function slugifySkillName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '-').replace(/^-+|-+$/g, '') || 'skill'
}

/** The `name:` front-matter field of a SKILL.md, else its folder name. */
function readSkillName(skillFile: string): string {
  try {
    const match = fs.readFileSync(skillFile, 'utf8').slice(0, SKILL_HEADER_BYTES).match(SKILL_NAME_PATTERN)
    if (match?.[1].trim()) return match[1].trim()
  } catch {
    // Fall back to the folder name.
  }
  return path.basename(path.dirname(skillFile))
}

function isManagedPath(p: string): boolean {
  return MANAGED_PATH_PATTERN.test(p)
}

function isUserOwnedSkillPath(p: string): boolean {
  return isInside(p, homeDir()) && !isManagedPath(p)
}

function statFollowingLinks(p: string): fs.Stats | null {
  try {
    return fs.statSync(p)
  } catch {
    return null
  }
}

function isSymlink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink()
  } catch {
    return false
  }
}

function indexRoots(claudeHomes: string[]): { dir: string; hint: string; maxDepth: number }[] {
  const home = homeDir()
  const roots = [
    { dir: SHARED_SKILLS_DIR(), hint: 'agent-skills', maxDepth: SKILL_INDEX_MAX_DEPTH },
    { dir: path.join(CODEX_DIR(), 'skills'), hint: 'codex', maxDepth: SKILL_INDEX_MAX_DEPTH },
    { dir: path.join(CODEX_DIR(), 'plugins'), hint: 'codex-plugin', maxDepth: PLUGIN_INDEX_MAX_DEPTH },
    { dir: path.join(CURSOR_DIR(), 'skills'), hint: 'cursor', maxDepth: SKILL_INDEX_MAX_DEPTH },
    { dir: path.join(CURSOR_DIR(), 'skills-cursor'), hint: 'cursor', maxDepth: SKILL_INDEX_MAX_DEPTH },
    { dir: path.join(ANTIGRAVITY_DIR(), 'skills'), hint: 'antigravity', maxDepth: SKILL_INDEX_MAX_DEPTH },
    { dir: path.join(ANTIGRAVITY_DIR(), 'builtin', 'skills'), hint: 'antigravity', maxDepth: SKILL_INDEX_MAX_DEPTH },
    { dir: path.join(ANTIGRAVITY_DIR(), 'plugin_data'), hint: 'antigravity', maxDepth: PLUGIN_INDEX_MAX_DEPTH }
  ]
  for (const claudeHome of new Set([path.join(home, '.claude'), ...claudeHomes])) {
    roots.push({ dir: path.join(claudeHome, 'skills'), hint: 'claude', maxDepth: SKILL_INDEX_MAX_DEPTH })
    roots.push({ dir: path.join(claudeHome, 'plugins'), hint: 'claude-plugin', maxDepth: PLUGIN_INDEX_MAX_DEPTH })
  }
  return roots
}

/** Every SKILL.md under the known skill and plugin folders, grouped by skill name. */
function indexLocalSkills(claudeHomes: string[]): Map<string, SkillLocation[]> {
  const byName = new Map<string, SkillLocation[]>()
  const seen = new Set<string>()
  const walk = (dir: string, hint: string, depth: number, maxDepth: number, viaSymlink: boolean) => {
    if (depth > maxDepth) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      const full = path.join(dir, entry.name)
      const linked = viaSymlink || entry.isSymbolicLink()
      const stat = entry.isSymbolicLink() ? statFollowingLinks(full) : null
      if (entry.isSymbolicLink() && !stat) continue
      const isFile = stat ? stat.isFile() : entry.isFile()
      const isDir = stat ? stat.isDirectory() : entry.isDirectory()
      if (isFile && entry.name === SKILL_FILE) {
        if (seen.has(full)) continue
        seen.add(full)
        const name = readSkillName(full)
        byName.set(name, [...(byName.get(name) ?? []), { filePath: full, isSymlink: linked, rootHint: hint }])
      } else if (isDir) {
        walk(full, hint, depth + 1, maxDepth, linked)
      }
    }
  }
  for (const root of indexRoots(claudeHomes)) walk(root.dir, root.hint, 0, root.maxDepth, false)
  return byName
}

/** Whether a local SKILL.md root matches the source label Orca reports for a skill. */
function locationMatchesSource(location: SkillLocation, sourceLabel: string): boolean {
  const label = sourceLabel.toLowerCase()
  if (label.includes('agent skills')) return location.rootHint === 'agent-skills'
  if (label.includes('claude plugin')) return location.rootHint === 'claude-plugin'
  if (label.includes('claude')) return location.rootHint === 'claude' || location.rootHint === 'claude-plugin'
  if (label.includes('codex')) return location.rootHint.startsWith('codex')
  if (label.includes('cursor')) return location.rootHint === 'cursor'
  if (label.includes('antigravity')) return location.rootHint === 'antigravity'
  return true
}

/**
 * Counts copies that need attention: only when a user-owned copy collides with another copy.
 * Several synced buckets of the same skill count as one managed source; pure bundled/plugin
 * overlaps are ignored. Sets `duplicateCount` on every entry and returns the colliding names.
 */
function markDuplicates(skills: SkillEntry[]): number {
  const byName = new Map<string, SkillEntry[]>()
  for (const skill of skills) byName.set(skill.name, [...(byName.get(skill.name) ?? []), skill])
  let duplicateNames = 0
  for (const copies of byName.values()) {
    const syncedCopies = copies.filter((s) => s.managedSync).length
    const effectiveCount = copies.length - Math.max(0, syncedCopies - 1)
    const count = copies.some((s) => !s.managed) && effectiveCount > 1 ? effectiveCount : 1
    if (count > 1) duplicateNames += 1
    for (const skill of copies) skill.duplicateCount = count
  }
  return duplicateNames
}

export interface SkillScanInput {
  orcaSkills: JsonObject[]
  claudeHomes: ClaudeHome[]
  pausedNames: string[]
  usage: UsageStats
}

export interface SkillScan {
  skills: SkillEntry[]
  alerts: SonarAlert[]
  duplicateSkillNames: number
  uniqueSkillCount: number
}

export function scanSkills(input: SkillScanInput): SkillScan {
  const index = indexLocalSkills(input.claudeHomes.map((h) => h.path))
  const claimed = new Set<string>()
  const pickLocation = (name: string, sourceLabel: string): SkillLocation | null => {
    const candidates = index.get(name) ?? []
    const location =
      candidates.find((c) => !claimed.has(c.filePath) && locationMatchesSource(c, sourceLabel)) ??
      candidates.find((c) => !claimed.has(c.filePath)) ??
      candidates[0] ??
      null
    if (location) claimed.add(location.filePath)
    return location
  }
  const paused = new Set(input.pausedNames)
  const usageOf = (name: string) => {
    const usage = input.usage.skillCalls.get(name)
    return { calls30d: usage?.count ?? 0, lastUsedAt: usage ? new Date(usage.lastAt).toISOString() : null }
  }

  const skills: SkillEntry[] = input.orcaSkills.map((raw) => {
    const name = String(raw.name ?? '')
    const description = String(raw.description ?? '')
    const sourceKind = String(raw.sourceKind ?? 'unknown')
    const sourceLabel = String(raw.sourceLabel ?? 'unknown')
    const location = pickLocation(name, sourceLabel)
    const filePath = location ? shortenPath(location.filePath) : null
    const managedSync = Boolean(filePath?.includes('/skills/synced/'))
    return {
      id: String(raw.id ?? name),
      name,
      description: description.slice(0, DESCRIPTION_MAX_LENGTH),
      providers: Array.isArray(raw.providers) ? raw.providers.map(String) : [],
      sourceKind,
      sourceLabel,
      filePath,
      isSymlink: location?.isSymlink ?? false,
      managed: sourceKind === 'bundled' || sourceKind === 'plugin' || managedSync || Boolean(filePath && /\/(\.system|builtin)\//.test(filePath)),
      managedSync,
      estTokens: Math.ceil((name.length + description.length) / CHARS_PER_TOKEN),
      duplicateCount: 1,
      ...usageOf(name),
      paused: paused.has(name)
    }
  })
  const uniqueSkillCount = new Set(skills.map((s) => s.name)).size
  // Paused skills are gone from disk; keep them listed so they can be resumed.
  for (const name of paused) {
    if (skills.some((s) => s.name === name)) continue
    skills.push({
      id: `paused:${name}`,
      name,
      description: '',
      providers: [],
      sourceKind: 'paused',
      sourceLabel: 'Sonar',
      filePath: null,
      isSymlink: false,
      managed: false,
      managedSync: false,
      estTokens: 0,
      duplicateCount: 1,
      ...usageOf(name),
      paused: true
    })
  }

  const duplicateSkillNames = markDuplicates(skills)
  const alerts: SonarAlert[] = []
  if (duplicateSkillNames > 0) {
    const fromTrashFolders = skills.some((s) => s.filePath?.includes(`/${SKILL_TRASH_FOLDER}/`))
    alerts.push({
      id: 'duplicate-skills',
      code: 'duplicate-skills',
      severity: 'warning',
      category: 'duplicate',
      params: { dupes: duplicateSkillNames, total: skills.length, fromTrashFolders: fromTrashFolders ? 1 : 0 },
      actionKind: fromTrashFolders ? 'purge-skill-trash' : null,
      actionTarget: null,
      command: null
    })
  }
  return { skills, alerts, duplicateSkillNames, uniqueSkillCount }
}

/** Skill names directly inside a skills folder (each sub-folder or link with a SKILL.md). */
export function listDirectSkillNames(skillsDir: string): string[] {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true })
  } catch {
    return []
  }
  const names = new Set<string>()
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'synced' || entry.name === 'node_modules') continue
    const skillFile = path.join(skillsDir, entry.name, SKILL_FILE)
    if (fs.existsSync(skillFile)) names.add(readSkillName(skillFile))
  }
  return Array.from(names).sort()
}

export function listSkillTargets(claudeHomes: ClaudeHome[]): SkillTarget[] {
  const target = (id: string, label: string, harness: SkillTarget['harness'], scope: SkillTarget['scope'], skillsDir: string): SkillTarget => ({
    id: `${id}:${skillsDir}`,
    label,
    harness,
    scope,
    skillsDir,
    activeSkills: listDirectSkillNames(skillsDir),
    readonly: false
  })
  const targets = [target('shared', 'Shared', 'shared', 'shared', SHARED_SKILLS_DIR())]
  for (const home of claudeHomes) {
    if (!home.orphan) targets.push(target('claude', home.label, 'claude', home.scope, path.join(home.path, 'skills')))
  }
  if (fs.existsSync(CURSOR_DIR())) targets.push(target('cursor', 'Cursor', 'cursor', 'shared', path.join(CURSOR_DIR(), 'skills')))
  if (fs.existsSync(CODEX_DIR())) targets.push(target('codex', 'Codex', 'codex', 'unknown', path.join(CODEX_DIR(), 'skills')))
  if (fs.existsSync(ANTIGRAVITY_DIR())) targets.push(target('antigravity', 'Antigravity', 'antigravity', 'shared', path.join(ANTIGRAVITY_DIR(), 'skills')))
  return targets
}

export function repoSkillDirs(repoPath: string): string[] {
  return REPO_SKILL_DIRS.map((dir) => path.join(repoPath, dir))
}

export function listRepoSkillStates(repoPaths: string[]): RepoSkillState[] {
  return repoPaths.map((repoPath) => ({
    path: repoPath,
    shortPath: shortenPath(repoPath),
    name: path.basename(repoPath),
    activeSkills: Array.from(new Set(repoSkillDirs(repoPath).flatMap(listDirectSkillNames))).sort()
  }))
}

/** The entry for `skillName` directly inside `skillsDir`: by folder name, slug or front-matter name. */
function findSkillEntry(skillsDir: string, skillName: string): string | null {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true })
  } catch {
    return null
  }
  const slug = slugifySkillName(skillName)
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'synced') continue
    const full = path.join(skillsDir, entry.name)
    if (entry.name === skillName || entry.name === slug) return full
    const skillFile = path.join(full, SKILL_FILE)
    if (fs.existsSync(skillFile) && readSkillName(skillFile) === skillName) return full
  }
  return null
}

/** Unlinks a symlinked skill, or moves a real skill folder to the Trash. */
function removeSkillEntry(entryPath: string, trashLabel: string): void {
  if (isSymlink(entryPath)) fs.unlinkSync(entryPath)
  else moveToTrash(entryPath, trashLabel)
}

const pausedCopyDir = (skillName: string): string => path.join(PAUSED_SKILLS_DIR(), slugifySkillName(skillName))

/** The folder to link when enabling a skill: a user-owned real folder first, then any copy. */
export function findSkillSourceDir(skillName: string, options: { includePaused: boolean }): string | null {
  if (options.includePaused && fs.existsSync(path.join(pausedCopyDir(skillName), SKILL_FILE))) {
    return pausedCopyDir(skillName)
  }
  const candidates = indexLocalSkills(allClaudeHomes()).get(skillName) ?? []
  const outsideTrash = (c: SkillLocation) => !c.filePath.includes(`/${SKILL_TRASH_FOLDER}/`) && !isManagedPath(c.filePath)
  const preferred = candidates.find((c) => !c.isSymlink && outsideTrash(c)) ?? candidates.find(outsideTrash) ?? candidates[0]
  if (!preferred) return null
  try {
    return fs.realpathSync(path.dirname(preferred.filePath))
  } catch {
    return path.dirname(preferred.filePath)
  }
}

/** Symlinks in `dirs` that point at `realDir`. */
function findLinksTo(realDir: string, dirs: string[]): string[] {
  const links: string[] = []
  for (const dir of dirs) {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isSymbolicLink()) continue
      const link = path.join(dir, entry.name)
      try {
        if (fs.realpathSync(link) === realDir) links.push(link)
      } catch {
        // Dangling link: not ours to judge here.
      }
    }
  }
  return links
}

export interface SkillToggleOptions {
  /** Set for a repo's skills folder: keeps `.claude/skills/` out of `git status`. */
  repoPath: string | null
  /** Other skills folders that may symlink to a real folder being disabled. */
  otherDirs: string[]
}

/** Links `sourceDir` into `skillsDir` (enable) or removes the skill from it (disable). */
export function setSkillInDir(
  skillsDir: string,
  skillName: string,
  enable: boolean,
  sourceDir: string | null,
  options: SkillToggleOptions
): ActionOutcome {
  const params = { skill: skillName, dir: shortenPath(skillsDir) }
  const existing = findSkillEntry(skillsDir, skillName)
  if (enable) {
    if (existing) return { ok: true, code: 'skill-already-enabled', params }
    if (!sourceDir || !fs.existsSync(path.join(sourceDir, SKILL_FILE))) return { ok: false, code: 'skill-source-missing', params }
    const linkPath = path.join(skillsDir, slugifySkillName(skillName))
    if (path.resolve(linkPath) === path.resolve(sourceDir)) return { ok: true, code: 'skill-already-enabled', params }
    fs.mkdirSync(skillsDir, { recursive: true })
    fs.symlinkSync(sourceDir, linkPath, 'dir')
    if (options.repoPath) addGitExclude(options.repoPath, '.claude/skills/')
    return { ok: true, code: 'skill-enabled', params }
  }
  if (!existing) return { ok: true, code: 'skill-already-disabled', params }
  if (!isSymlink(existing)) {
    if (!isUserOwnedSkillPath(existing)) return { ok: false, code: 'skill-protected', params }
    const links = findLinksTo(fs.realpathSync(existing), options.otherDirs)
    if (links.length > 0) return { ok: false, code: 'skill-linked-elsewhere', params: { ...params, links: links.length } }
  }
  removeSkillEntry(existing, 'skill')
  return { ok: true, code: 'skill-disabled', params }
}

/**
 * Keeps a real copy in `~/.sonar/paused-skills/<slug>`, then removes the skill from every
 * editable folder (links unlinked, real folders to the Trash). Returns the record to store.
 */
export function pauseSkill(skillName: string, editableDirs: string[]): { outcome: ActionOutcome; record: PausedSkillRecord | null } {
  const params = { skill: skillName }
  const sourceDir = findSkillSourceDir(skillName, { includePaused: false })
  const entries = editableDirs.map((dir) => ({ dir, entry: findSkillEntry(dir, skillName) })).filter((e) => e.entry !== null)
  if (!sourceDir || entries.length === 0) return { outcome: { ok: false, code: 'skill-nothing-to-pause', params }, record: null }

  const pausedDir = pausedCopyDir(skillName)
  if (fs.existsSync(pausedDir)) moveToTrash(pausedDir, 'stale-paused-skill')
  fs.mkdirSync(PAUSED_SKILLS_DIR(), { recursive: true })
  fs.cpSync(sourceDir, pausedDir, { recursive: true, dereference: true })

  const originalRealDir = entries.find((e) => !isSymlink(e.entry as string))?.dir ?? null
  for (const { entry } of entries) removeSkillEntry(entry as string, 'paused-skill')
  return {
    outcome: { ok: true, code: 'skill-paused', params: { ...params, count: entries.length } },
    record: { slug: slugifySkillName(skillName), targetDirs: entries.map((e) => e.dir), originalRealDir }
  }
}

/** Moves the paused copy back to its original folder and re-links it everywhere else it was. */
export function resumeSkill(skillName: string, record: PausedSkillRecord | null): ActionOutcome {
  const params = { skill: skillName }
  const pausedDir = path.join(PAUSED_SKILLS_DIR(), record?.slug ?? slugifySkillName(skillName))
  if (!fs.existsSync(path.join(pausedDir, SKILL_FILE))) return { ok: false, code: 'skill-paused-copy-missing', params }

  const targets = record?.targetDirs.length ? record.targetDirs : [SHARED_SKILLS_DIR()]
  const primaryDir = record?.originalRealDir && targets.includes(record.originalRealDir) ? record.originalRealDir : targets[0]
  const primaryCopy = path.join(primaryDir, path.basename(pausedDir))
  fs.mkdirSync(primaryDir, { recursive: true })
  if (!fs.existsSync(primaryCopy)) fs.renameSync(pausedDir, primaryCopy)

  let restored = 1
  for (const dir of targets) {
    if (dir === primaryDir) continue
    const result = setSkillInDir(dir, skillName, true, primaryCopy, { repoPath: null, otherDirs: [] })
    if (result.ok) restored += 1
  }
  return { ok: true, code: 'skill-resumed', params: { ...params, count: restored } }
}

/** Removes every user-owned copy of a skill (links unlinked, real folders and paused copy to the Trash). */
export function deleteSkill(skillName: string, editableDirs: string[]): ActionOutcome {
  const params = { skill: skillName }
  let removed = 0
  for (const dir of editableDirs) {
    const entry = findSkillEntry(dir, skillName)
    if (!entry || (!isSymlink(entry) && !isUserOwnedSkillPath(entry))) continue
    removeSkillEntry(entry, 'deleted-skill')
    removed += 1
  }
  const pausedDir = pausedCopyDir(skillName)
  if (fs.existsSync(pausedDir)) {
    moveToTrash(pausedDir, 'deleted-skill')
    removed += 1
  }
  return removed > 0
    ? { ok: true, code: 'skill-deleted', params: { ...params, count: removed } }
    : { ok: false, code: 'skill-nothing-to-delete', params }
}

/** Moves one listed, user-owned duplicate copy (its SKILL.md folder) to the Trash. */
export function trashSkillCopy(filePath: string, listedUserCopies: ReadonlySet<string>): ActionOutcome {
  const skillFile = expandHome(filePath)
  const params = { name: path.basename(path.dirname(skillFile)) }
  if (!listedUserCopies.has(filePath) || path.basename(skillFile) !== SKILL_FILE || !fs.existsSync(skillFile)) {
    return { ok: false, code: 'skill-not-found', params }
  }
  const skillDir = path.dirname(skillFile)
  if (!isUserOwnedSkillPath(skillDir) || !skillDir.split(path.sep).includes('skills')) {
    return { ok: false, code: 'skill-protected', params }
  }
  moveToTrash(skillDir, 'skill')
  return { ok: true, code: 'skill-trashed', params }
}

/** Moves leftover `skills/.trash` folders (from other tools) to the Trash. */
export function purgeSkillTrashFolders(claudeHomes: string[]): ActionOutcome {
  const folders = [
    SHARED_SKILLS_DIR(),
    path.join(CODEX_DIR(), 'skills'),
    path.join(CURSOR_DIR(), 'skills'),
    ...new Set([path.join(homeDir(), '.claude'), ...claudeHomes].map((home) => path.join(home, 'skills')))
  ].map((dir) => path.join(dir, SKILL_TRASH_FOLDER))
  let count = 0
  for (const folder of folders) {
    if (!fs.existsSync(folder)) continue
    moveToTrash(folder, 'skills-trash')
    count += 1
  }
  return { ok: true, code: 'skill-trash-purged', params: { count } }
}
