// The only way Sonar changes files it does not own: refuse unparsable configs, keep a
// timestamped backup, write through a temp file + rename, and move deletions to the Trash.
import * as fs from 'node:fs'
import * as path from 'node:path'
import { homeDir } from './paths.ts'

const BACKUP_INFIX = '.sonar-bak-'
const MAX_BACKUPS_PER_FILE = 10

/** A config file exists but cannot be parsed; writing it back would lose the user's content. */
export class UnreadableConfigError extends Error {
  readonly filePath: string
  constructor(filePath: string) {
    super(`Refusing to rewrite unparsable config: ${filePath}`)
    this.filePath = filePath
  }
}

/** A deletion could not be moved to the Trash (another volume, permissions…); nothing was removed. */
export class TrashError extends Error {
  readonly filePath: string
  constructor(filePath: string, cause: unknown) {
    super(`Could not move to Trash: ${filePath} (${cause instanceof Error ? cause.message : String(cause)})`)
    this.filePath = filePath
  }
}

export type JsonObject = Record<string, unknown>

export function isObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** For scans: the parsed object, or null when missing, unreadable or not an object. */
export function readJsonOrNull(filePath: string): JsonObject | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    return isObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** For writes: `{}` only when the file does not exist; throws when it exists but is not a JSON object. */
export function readJsonForUpdate(filePath: string): JsonObject {
  if (!fs.existsSync(filePath)) return {}
  const parsed = readJsonOrNull(filePath)
  if (!parsed) throw new UnreadableConfigError(filePath)
  return parsed
}

export function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

/** Follows symlinks so a dotfiles-managed config is updated in place instead of replaced. */
function resolveWriteTarget(filePath: string): string {
  try {
    return fs.realpathSync(filePath)
  } catch {
    return filePath
  }
}

/** Copies `filePath` next to itself as `<name>.sonar-bak-<timestamp>` and keeps the newest few. */
export function backupFile(filePath: string): string | null {
  const target = resolveWriteTarget(filePath)
  if (!fs.existsSync(target)) return null
  const backupPath = `${target}${BACKUP_INFIX}${timestamp()}`
  fs.copyFileSync(target, backupPath)
  pruneBackups(target)
  return backupPath
}

function pruneBackups(target: string): void {
  const dir = path.dirname(target)
  const prefix = path.basename(target) + BACKUP_INFIX
  try {
    const backups = fs
      .readdirSync(dir)
      .filter((name) => name.startsWith(prefix))
      .sort()
      .reverse()
    for (const old of backups.slice(MAX_BACKUPS_PER_FILE)) fs.unlinkSync(path.join(dir, old))
  } catch {
    // Pruning is housekeeping; never fail a write because of it.
  }
}

/** Writes through `<file>.sonar-tmp-<pid>` + rename, keeping the original file mode (configs may be 0600). */
export function writeTextAtomic(filePath: string, text: string, options: { backup: boolean }): void {
  const target = resolveWriteTarget(filePath)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  let mode = 0o644
  try {
    mode = fs.statSync(target).mode & 0o777
  } catch {
    // New file: default mode.
  }
  if (options.backup) backupFile(target)
  const tmp = `${target}.sonar-tmp-${process.pid}`
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode })
    fs.chmodSync(tmp, mode)
    fs.renameSync(tmp, target)
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    throw err
  }
}

export function writeJsonAtomic(filePath: string, data: JsonObject, options: { backup: boolean }): void {
  writeTextAtomic(filePath, JSON.stringify(data, null, 2) + '\n', options)
}

function trashDir(): string {
  return process.platform === 'darwin'
    ? path.join(homeDir(), '.Trash')
    : path.join(homeDir(), '.local', 'share', 'Trash', 'files')
}

/**
 * Moves a file or folder to the user's Trash under a unique name and returns the new path.
 * Never deletes: a move that cannot be done in one rename (another volume) throws TrashError.
 * ponytail: plain rename, so no Finder "Put Back" metadata; use osascript if that matters.
 */
export function moveToTrash(targetPath: string, label: string): string {
  const dir = trashDir()
  const dest = path.join(dir, `sonar-${label}-${path.basename(targetPath)}-${timestamp()}`)
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.renameSync(targetPath, dest)
  } catch (err) {
    throw new TrashError(targetPath, err)
  }
  return dest
}

/** Adds `pattern` to `<repo>/.git/info/exclude` once, so Sonar's repo-local files stay out of `git status`. */
export function addGitExclude(repoPath: string, pattern: string): void {
  const infoDir = path.join(repoPath, '.git', 'info')
  if (!fs.existsSync(infoDir)) return // A worktree's `.git` is a file; leave it alone.
  const excludeFile = path.join(infoDir, 'exclude')
  try {
    const current = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, 'utf8') : ''
    if (current.split(/\r?\n/).includes(pattern)) return
    fs.appendFileSync(excludeFile, `${current.endsWith('\n') || current === '' ? '' : '\n'}${pattern}\n`, 'utf8')
  } catch {
    // Excluding is a convenience; the write it accompanies already succeeded.
  }
}
