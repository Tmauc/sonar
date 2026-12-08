// Sonar's trusted worker: caches scan snapshots, answers the panel and the matrix editor, and runs
// every write behind the Fast Write Guard, one at a time, against targets taken from the snapshot.
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { PluginRequestInput, PluginRequestOutput, PluginRequests } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import type { ActionOutcome, ActionResult, OpenResult, ScopeTag, SonarSnapshot } from './protocol.ts'
import { trashOrphanProfile } from './core/accounts.ts'
import { readSonarConfig } from './core/config.ts'
import { addGitExclude, isObject, TrashError, UnreadableConfigError, type JsonObject } from './core/fs-safe.ts'
import { checkWriteGuard } from './core/guard.ts'
import { cleanDeadProjectPaths, setClaudeMcpAutoApprove, setToolMcp, type RemovedMcp } from './core/mcp.ts'
import { allClaudeHomes, expandHome, isInside } from './core/paths.ts'
import { runScopeScript, setRepoMcpAccess, trashHiddenWorktrees } from './core/repos.ts'
import { runSonarScan } from './core/scan.ts'
import {
  deleteSkill,
  findSkillSourceDir,
  pauseSkill,
  purgeSkillTrashFolders,
  repoSkillDirs,
  resumeSkill,
  setSkillInDir,
  trashSkillCopy,
  type PausedSkillRecord
} from './core/skills.ts'

/** Storage keys and shapes are kept from earlier versions so existing data keeps working. */
const STORAGE_KEYS = {
  snapshot: 'sonar.snapshot.v1',
  scopeOverrides: 'sonar.scopeOverrides.v1',
  /** MCP name → the JSON config a disable removed, for a later enable. */
  mcpVault: 'sonar.mcpVault.v1',
  /** MCP name → where it was active before a pause. */
  mcpPaused: 'sonar.mcpPaused.v1',
  /** Skill name → PausedSkillRecord. */
  skillPaused: 'sonar.skillPaused.v1'
} as const
const SNAPSHOT_MAX_AGE_MS = 60_000
const MATRIX_DIR = '.sonar'
const MATRIX_RELATIVE_PATH = `${MATRIX_DIR}/matrix.sonar.json`
const STATUS_BAR_ITEM_ID = 'sonar-status'
const USER_SCOPES: readonly ScopeTag[] = ['work', 'personal', 'shared']

interface PausedMcpRecord {
  targets: string[]
  config: JsonObject | null
  /** Added in 1.0: Codex tables removed by the pause, by target id. */
  codexBlocks?: Record<string, string>
}

type ActionName = {
  [K in keyof PluginRequests]: PluginRequests[K] extends { output: ActionResult } ? K : never
}[keyof PluginRequests]
type ActionInput<K extends ActionName> = PluginRequestInput<K>

/** Strips `undefined` and non-JSON values so every payload crosses the RPC boundary intact. */
function toJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function outcome(ok: boolean, code: ActionOutcome['code'], params: ActionOutcome['params'] = {}): ActionOutcome {
  return { ok, code, params }
}

function outcomeFromError(err: unknown): ActionOutcome {
  if (err instanceof UnreadableConfigError) return outcome(false, 'config-unreadable', { file: err.filePath })
  if (err instanceof TrashError) return outcome(false, 'trash-failed', { path: err.filePath })
  return outcome(false, 'error', { message: err instanceof Error ? err.message : String(err) })
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export default function activate(orca: OrcaWorkerApi): void {
  let inFlightScan: Promise<SonarSnapshot> | null = null
  let writeQueue: Promise<unknown> = Promise.resolve()

  /** ponytail: one global queue for every write; per-file locks if actions ever need to overlap. */
  function withWriteLock<T>(task: () => Promise<T>): Promise<T> {
    const run = writeQueue.then(task, task)
    writeQueue = run.catch(() => undefined)
    return run
  }

  async function readMap<T>(key: string): Promise<Record<string, T>> {
    const raw = await orca.storage.get(key).catch(() => null)
    return isObject(raw) ? ({ ...raw } as Record<string, T>) : {}
  }

  async function writeMap(key: string, map: Record<string, unknown>): Promise<void> {
    await orca.storage.set(key, toJson(map) as never)
  }

  async function readCachedSnapshot(): Promise<SonarSnapshot | null> {
    const raw = await orca.storage.get(STORAGE_KEYS.snapshot).catch(() => null)
    return isObject(raw) && typeof raw.generatedAt === 'number' && Array.isArray(raw.alerts) ? (raw as unknown as SonarSnapshot) : null
  }

  async function updateStatusBar(snapshot: SonarSnapshot): Promise<void> {
    const dangers = snapshot.alerts.filter((a) => a.severity === 'danger').length
    const warnings = snapshot.alerts.filter((a) => a.severity === 'warning').length
    const { summary } = snapshot
    await orca.host
      .call('statusBar.update', {
        id: STATUS_BAR_ITEM_ID,
        text: dangers + warnings > 0 ? `Sonar (${dangers + warnings})` : 'Sonar',
        tone: dangers > 0 ? 'danger' : warnings > 0 ? 'warning' : 'success',
        tooltip: `Sonar: ${summary.accountCount} accounts, ${summary.mcpCount} MCP servers, ${summary.skillCount} skills`,
        visible: true
      })
      .catch(() => undefined) // Desktop only; absent in tests and browser clients.
  }

  function performScan(): Promise<SonarSnapshot> {
    inFlightScan ??= (async () => {
      try {
        const [guard, scopeOverrides, pausedMcps, pausedSkills] = await Promise.all([
          checkWriteGuard(orca.host),
          readMap<ScopeTag>(STORAGE_KEYS.scopeOverrides),
          readMap<PausedMcpRecord>(STORAGE_KEYS.mcpPaused),
          readMap<PausedSkillRecord>(STORAGE_KEYS.skillPaused)
        ])
        const snapshot = toJson(
          await runSonarScan({
            guard,
            scopeOverrides,
            pausedMcpNames: Object.keys(pausedMcps),
            pausedSkillNames: Object.keys(pausedSkills)
          })
        )
        await orca.storage.set(STORAGE_KEYS.snapshot, snapshot as never).catch(() => undefined)
        await updateStatusBar(snapshot)
        orca.panels.post('sonar.updated', snapshot)
        return snapshot
      } finally {
        inFlightScan = null
      }
    })()
    return inFlightScan
  }

  async function latestSnapshot(): Promise<SonarSnapshot> {
    return (await readCachedSnapshot()) ?? performScan()
  }

  async function listWorkspaces() {
    const listed = await orca.host.call('workspace.list').catch(() => null)
    return listed?.workspaces ?? []
  }

  /**
   * Registers a write action: queued behind other writes, refused while the guard is locked,
   * run against the cached snapshot (or a fresh one with `fresh`), then answered with a new scan.
   */
  function registerAction<K extends ActionName>(
    name: K,
    run: (input: ActionInput<K>, snapshot: SonarSnapshot) => ActionOutcome | Promise<ActionOutcome>,
    options: { guarded: boolean; fresh?: boolean } = { guarded: true }
  ): void {
    // ActionName guarantees every K answers an ActionResult; TypeScript cannot narrow that generically.
    const handler = (input: ActionInput<K>) =>
      withWriteLock(async (): Promise<PluginRequestOutput<K>> => {
        if (options.guarded) {
          const guard = await checkWriteGuard(orca.host)
          if (guard.locked) {
            const params = { agents: guard.activeAgentCount, locks: guard.claudeLocks.length }
            return toJson<ActionResult>({ ...outcome(false, 'guard-blocked', params), snapshot: null }) as PluginRequestOutput<K>
          }
        }
        let result: ActionOutcome
        try {
          result = await run(input, options.fresh ? await performScan() : await latestSnapshot())
        } catch (err) {
          result = outcomeFromError(err)
        }
        return toJson<ActionResult>({ ...result, snapshot: await performScan() }) as PluginRequestOutput<K>
      })
    orca.panels.handle(name, handler)
  }

  async function openMatrixTab(): Promise<OpenResult> {
    const snapshot = await latestSnapshot()
    const workspaces = (await listWorkspaces()).filter((w) => w.hostId === 'local' || w.hostId === null)
    const focusedId = (await orca.host.call('workspace.readContext').catch(() => null))?.workspaceId
    const workspace = workspaces.find((w) => w.id === focusedId) ?? workspaces.find((w) => w.kind === 'folder') ?? workspaces[0]
    if (!workspace) return { opened: false, reason: 'no-workspace' }
    try {
      const matrixFile = path.join(workspace.path, MATRIX_RELATIVE_PATH)
      fs.mkdirSync(path.dirname(matrixFile), { recursive: true })
      fs.writeFileSync(matrixFile, JSON.stringify(snapshot, null, 2) + '\n', 'utf8')
      // The matrix lists emails and paths: keep it out of the workspace's Git history.
      addGitExclude(workspace.path, `${MATRIX_DIR}/`)
      await orca.host.call('editor.open', { workspaceId: workspace.id, path: MATRIX_RELATIVE_PATH })
      return { opened: true, reason: null }
    } catch {
      return { opened: false, reason: 'error' }
    }
  }

  orca.panels.handle('sonar.getSnapshot', async (input) => {
    const cached = input?.force ? null : await readCachedSnapshot()
    return cached && Date.now() - cached.generatedAt < SNAPSHOT_MAX_AGE_MS ? cached : performScan()
  })

  orca.panels.handle('sonar.openMatrix', () => openMatrixTab())

  orca.panels.handle('sonar.openFile', async (input): Promise<OpenResult> => {
    if (!isNonEmptyString(input?.path)) return { opened: false, reason: 'error' }
    const filePath = path.resolve(expandHome(input.path))
    const workspace = (await listWorkspaces())
      .filter((w) => isInside(filePath, w.path))
      .sort((a, b) => b.path.length - a.path.length)[0]
    if (!workspace) return { opened: false, reason: 'outside-workspaces' }
    try {
      await orca.host.call('editor.open', { workspaceId: workspace.id, path: path.relative(workspace.path, filePath) })
      return { opened: true, reason: null }
    } catch {
      return { opened: false, reason: 'error' }
    }
  })

  // Only Sonar's own storage changes, so the guard does not apply.
  registerAction(
    'sonar.setMcpScope',
    async ({ name, scope }) => {
      if (!isNonEmptyString(name) || !USER_SCOPES.includes(scope)) return outcome(false, 'invalid-input')
      const overrides = await readMap<ScopeTag>(STORAGE_KEYS.scopeOverrides)
      await writeMap(STORAGE_KEYS.scopeOverrides, { ...overrides, [name]: scope })
      return outcome(true, 'scope-set', { name, scope })
    },
    { guarded: false }
  )

  registerAction('sonar.runMcpScope', () => runScopeScript(readSonarConfig().scopeScript))

  registerAction('sonar.cleanDeadPaths', () => cleanDeadProjectPaths())

  registerAction(
    'sonar.trashOrphanProfile',
    ({ profileId }, snapshot) => {
      const orphanIds = new Set(snapshot.accounts.filter((a) => a.orphan).map((a) => a.id.replace('claude:orphan:', '')))
      return trashOrphanProfile(String(profileId), orphanIds)
    },
    { guarded: true, fresh: true }
  )

  registerAction(
    'sonar.trashHiddenWorktrees',
    async (_input, snapshot) => {
      const workspacePaths = new Set((await listWorkspaces()).map((w) => path.resolve(w.path)))
      return trashHiddenWorktrees(snapshot.hiddenWorktrees, workspacePaths)
    },
    { guarded: true, fresh: true }
  )

  registerAction('sonar.trashSkill', ({ filePath }, snapshot) => {
    const userCopies = new Set(snapshot.skills.filter((s) => !s.managed && s.filePath).map((s) => s.filePath as string))
    return trashSkillCopy(String(filePath), userCopies)
  })

  registerAction('sonar.purgeSkillTrash', () => purgeSkillTrashFolders(allClaudeHomes()))

  // Repo-local deny rules only take effect in that repo's next session, so the guard does not apply.
  registerAction(
    'sonar.toggleRepoMcp',
    ({ repoPath, mcpName, allow }, snapshot) => {
      if (!isNonEmptyString(mcpName) || !snapshot.repoStates.some((r) => r.path === repoPath)) {
        return outcome(false, 'repo-not-found', { repo: String(repoPath) })
      }
      return setRepoMcpAccess(repoPath, mcpName, Boolean(allow))
    },
    { guarded: false }
  )

  registerAction('sonar.toggleToolMcp', async ({ targetId, mcpName, enable }, snapshot) => {
    const target = snapshot.toolTargets.find((t) => t.id === targetId && !t.readonly)
    if (!target || !isNonEmptyString(mcpName)) return outcome(false, 'target-not-found', { mcp: String(mcpName), target: String(targetId) })
    const vault = await readMap<JsonObject>(STORAGE_KEYS.mcpVault)
    const { outcome: result, removed } = setToolMcp(target, mcpName, Boolean(enable), { config: vault[mcpName] ?? null, codexBlock: null })
    if (removed?.config) await writeMap(STORAGE_KEYS.mcpVault, { ...vault, [mcpName]: removed.config })
    return result
  })

  registerAction('sonar.pauseMcp', async ({ mcpName }, snapshot) => {
    if (!isNonEmptyString(mcpName)) return outcome(false, 'invalid-input')
    const record: PausedMcpRecord = { targets: [], config: null, codexBlocks: {} }
    for (const target of snapshot.toolTargets.filter((t) => !t.readonly)) {
      const { outcome: result, removed } = setToolMcp(target, mcpName, false, null)
      if (result.code !== 'mcp-disabled' || !removed) continue
      record.targets.push(target.id)
      record.config ??= removed.config
      if (removed.codexBlock) record.codexBlocks![target.id] = removed.codexBlock
    }
    if (record.targets.length === 0) return outcome(false, 'mcp-not-active', { mcp: mcpName })
    await writeMap(STORAGE_KEYS.mcpPaused, { ...(await readMap(STORAGE_KEYS.mcpPaused)), [mcpName]: record })
    if (record.config) await writeMap(STORAGE_KEYS.mcpVault, { ...(await readMap(STORAGE_KEYS.mcpVault)), [mcpName]: record.config })
    return outcome(true, 'mcp-paused', { mcp: mcpName, count: record.targets.length })
  })

  registerAction('sonar.resumeMcp', async ({ mcpName }, snapshot) => {
    const pausedMap = await readMap<PausedMcpRecord>(STORAGE_KEYS.mcpPaused)
    const record = pausedMap[mcpName]
    if (!record || !Array.isArray(record.targets) || record.targets.length === 0) return outcome(false, 'mcp-not-paused', { mcp: String(mcpName) })
    const vault = await readMap<JsonObject>(STORAGE_KEYS.mcpVault)
    const failed: string[] = []
    for (const targetId of record.targets) {
      const target = snapshot.toolTargets.find((t) => t.id === targetId && !t.readonly)
      const restore: RemovedMcp = { config: record.config ?? vault[mcpName] ?? null, codexBlock: record.codexBlocks?.[targetId] ?? null }
      const result = target ? setToolMcp(target, mcpName, true, restore).outcome : null
      if (!result?.ok) failed.push(targetId)
    }
    // Keep whatever could not be restored so nothing is forgotten.
    if (failed.length > 0) pausedMap[mcpName] = { ...record, targets: failed }
    else delete pausedMap[mcpName]
    await writeMap(STORAGE_KEYS.mcpPaused, pausedMap)
    const restored = record.targets.length - failed.length
    return outcome(restored > 0, restored > 0 ? 'mcp-resumed' : 'mcp-config-missing', { mcp: mcpName, count: restored })
  })

  registerAction('sonar.deleteMcp', async ({ mcpName }, snapshot) => {
    if (!isNonEmptyString(mcpName)) return outcome(false, 'invalid-input')
    let count = 0
    for (const target of snapshot.toolTargets.filter((t) => !t.readonly)) {
      if (setToolMcp(target, mcpName, false, null).outcome.code === 'mcp-disabled') count += 1
    }
    for (const key of [STORAGE_KEYS.mcpPaused, STORAGE_KEYS.mcpVault]) {
      const map = await readMap(key)
      delete map[mcpName]
      await writeMap(key, map)
    }
    return outcome(true, 'mcp-deleted', { mcp: mcpName, count })
  })

  registerAction('sonar.setMcpPermission', ({ mcpName, autoApprove }) => {
    if (!isNonEmptyString(mcpName)) return outcome(false, 'invalid-input')
    return setClaudeMcpAutoApprove(mcpName, Boolean(autoApprove))
  })

  /** Every skills folder Sonar may edit: tool targets and both folders of each registered repo. */
  const editableSkillDirs = (snapshot: SonarSnapshot): string[] => [
    ...snapshot.skillTargets.filter((t) => !t.readonly).map((t) => t.skillsDir),
    ...snapshot.repoSkillStates.flatMap((r) => repoSkillDirs(r.path))
  ]

  registerAction('sonar.toggleToolSkill', ({ targetId, skillName, enable }, snapshot) => {
    const target = snapshot.skillTargets.find((t) => t.id === targetId && !t.readonly)
    if (!target || !isNonEmptyString(skillName)) return outcome(false, 'target-not-found', { skill: String(skillName), target: String(targetId) })
    const source = enable ? findSkillSourceDir(skillName, { includePaused: true }) : null
    const otherDirs = editableSkillDirs(snapshot).filter((dir) => dir !== target.skillsDir)
    return setSkillInDir(target.skillsDir, skillName, Boolean(enable), source, { repoPath: null, otherDirs })
  })

  registerAction('sonar.toggleRepoSkill', ({ repoPath, skillName, enable }, snapshot) => {
    if (!isNonEmptyString(skillName) || !snapshot.repoSkillStates.some((r) => r.path === repoPath)) {
      return outcome(false, 'repo-not-found', { repo: String(repoPath) })
    }
    const skillsDir = repoSkillDirs(repoPath)[0]
    const source = enable ? findSkillSourceDir(skillName, { includePaused: true }) : null
    const otherDirs = editableSkillDirs(snapshot).filter((dir) => dir !== skillsDir)
    return setSkillInDir(skillsDir, skillName, Boolean(enable), source, { repoPath, otherDirs })
  })

  registerAction('sonar.pauseSkill', async ({ skillName }, snapshot) => {
    if (!isNonEmptyString(skillName)) return outcome(false, 'invalid-input')
    const { outcome: result, record } = pauseSkill(skillName, editableSkillDirs(snapshot))
    if (record) await writeMap(STORAGE_KEYS.skillPaused, { ...(await readMap(STORAGE_KEYS.skillPaused)), [skillName]: record })
    return result
  })

  registerAction('sonar.resumeSkill', async ({ skillName }) => {
    const pausedMap = await readMap<PausedSkillRecord>(STORAGE_KEYS.skillPaused)
    const result = resumeSkill(String(skillName), pausedMap[skillName] ?? null)
    if (result.ok) {
      delete pausedMap[skillName]
      await writeMap(STORAGE_KEYS.skillPaused, pausedMap)
    }
    return result
  })

  registerAction('sonar.deleteSkill', async ({ skillName }, snapshot) => {
    if (!isNonEmptyString(skillName)) return outcome(false, 'invalid-input')
    const result = deleteSkill(skillName, editableSkillDirs(snapshot))
    const pausedMap = await readMap(STORAGE_KEYS.skillPaused)
    if (skillName in pausedMap) {
      delete pausedMap[skillName]
      await writeMap(STORAGE_KEYS.skillPaused, pausedMap)
    }
    return result
  })

  orca.commands.register('openMatrix', async () => {
    const result = await openMatrixTab()
    return result.opened ? 'Sonar matrix opened' : `Sonar matrix not opened (${result.reason})`
  })

  orca.commands.register('refresh', async () => {
    const snapshot = await performScan()
    return `Sonar refreshed in ${snapshot.durationMs} ms`
  })
}
