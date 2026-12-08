// Shared types and the frame <-> worker request contract. The worker never returns final
// user-facing text: alerts and action results carry a code plus params that the frames translate.
// Optional values are `null`, never `undefined`, so every payload survives JSON unchanged.

export type ScopeTag = 'work' | 'personal' | 'shared' | 'unknown'
export type AccountProvider = 'claude' | 'codex' | 'antigravity' | 'cursor'
export type McpHarness = 'orca' | AccountProvider | 'gemini' | 'opencode' | 'windsurf' | 'vscode'
export type SkillHarness = 'shared' | 'claude' | 'cursor' | 'codex' | 'antigravity'
export type Params = Record<string, string | number>

export type AlertSeverity = 'danger' | 'warning' | 'info'
export type AlertCode =
  | 'orphan-claude'
  | 'scope-missing'
  | 'orca-mcp-leak'
  | 'dead-project-paths'
  | 'duplicate-skills'
  | 'hidden-worktrees'
export type AlertCategory = 'leak' | 'duplicate' | 'orphan' | 'dead-path' | 'worktree'
export type AlertActionKind =
  | 'run-mcp-scope'
  | 'clean-dead-paths'
  | 'trash-orphan'
  | 'mark-mcp-shared'
  | 'trash-hidden-worktrees'
  | 'purge-skill-trash'

export interface SonarAlert {
  id: string
  code: AlertCode
  severity: AlertSeverity
  category: AlertCategory
  params: Params
  actionKind: AlertActionKind | null
  actionTarget: string | null
  command: string | null
}

export interface ActiveSessionGuard {
  locked: boolean
  activeAgentCount: number
  claudeLocks: string[]
}

export interface HiddenWorktreeEntry {
  path: string
  repoPath: string
  repoName: string
  agent: string
}

export interface AccountEntry {
  id: string
  provider: AccountProvider
  email: string
  label: string
  scope: ScopeTag
  orgName: string | null
  active: boolean
  orphan: boolean
  homePath: string | null
  sessionUsedPercent: number | null
  weeklyUsedPercent: number | null
}

export interface McpBinding {
  harness: McpHarness
  accountLabel: string
  scope: ScopeTag
  level: 'global' | 'project'
  projectPath: string | null
  deadPath: boolean
  transport: string
  configPath: string
}

export type McpLeakCode =
  | 'orca-global'
  | 'work-in-personal-blocked'
  | 'work-in-personal-open'
  | 'personal-in-work-blocked'
  | 'personal-in-work-open'

export interface McpEntry {
  name: string
  expectedScope: ScopeTag
  scopeOverridden: boolean
  bindings: McpBinding[]
  deniedInWorkRepos: string[]
  deniedInPersonalRepos: string[]
  leakStatus: 'ok' | 'leak' | 'partial'
  leakCode: McpLeakCode | null
  leakRepoCount: number | null
  calls30d: number
  lastUsedAt: string | null
  toolCount: number | null
  needsAuth: boolean
  paused: boolean
  autoApproved: boolean
}

export interface SkillEntry {
  id: string
  name: string
  description: string
  providers: string[]
  sourceKind: string
  sourceLabel: string
  filePath: string | null
  isSymlink: boolean
  managed: boolean
  managedSync: boolean
  estTokens: number
  duplicateCount: number
  calls30d: number
  lastUsedAt: string | null
  paused: boolean
}

export interface PluginEntry {
  id: string
  name: string
  harness: 'orca' | AccountProvider
  version: string
  status: string
  official: boolean
  bundled: boolean
}

export interface ScopeCoverage {
  scope: 'work' | 'personal'
  label: string
  rootPath: string
  totalRepos: number
  coveredRepos: number
  missingRepos: string[]
}

export interface RepoMcpState {
  path: string
  shortPath: string
  name: string
  deniedMcps: string[]
}

export interface ToolTarget {
  id: string
  label: string
  harness: 'orca' | AccountProvider
  scope: ScopeTag
  configPath: string
  activeMcps: string[]
  readonly: boolean
}

export interface SkillTarget {
  id: string
  label: string
  harness: SkillHarness
  scope: ScopeTag
  skillsDir: string
  activeSkills: string[]
  readonly: boolean
}

export interface RepoSkillState {
  path: string
  shortPath: string
  name: string
  activeSkills: string[]
}

export interface SonarSnapshot {
  generatedAt: number
  durationMs: number
  hasScopeScript: boolean
  detectedHarnesses: string[]
  guard: ActiveSessionGuard
  alerts: SonarAlert[]
  accounts: AccountEntry[]
  mcps: McpEntry[]
  skills: SkillEntry[]
  plugins: PluginEntry[]
  scopeCoverage: ScopeCoverage[]
  hiddenWorktrees: HiddenWorktreeEntry[]
  repoStates: RepoMcpState[]
  toolTargets: ToolTarget[]
  skillTargets: SkillTarget[]
  repoSkillStates: RepoSkillState[]
  summary: {
    accountCount: number
    orphanAccountCount: number
    mcpCount: number
    leakCount: number
    deadPathCount: number
    hiddenWorktreeCount: number
    skillCount: number
    uniqueSkillCount: number
    duplicateSkillNames: number
    zombieSkillCount: number
    totalSkillTokens: number
    pluginCount: number
  }
}

/** Every outcome a write action can report; the frames hold one message per code. */
export type ActionCode =
  | 'error'
  | 'guard-blocked'
  | 'invalid-input'
  | 'config-unreadable'
  | 'trash-failed'
  | 'scope-set'
  | 'scope-script-missing'
  | 'scope-script-done'
  | 'scope-script-failed'
  | 'dead-paths-cleaned'
  | 'orphan-trashed'
  | 'orphan-not-found'
  | 'worktrees-trashed'
  | 'skill-trashed'
  | 'skill-not-found'
  | 'skill-protected'
  | 'skill-trash-purged'
  | 'repo-not-found'
  | 'repo-mcp-allowed'
  | 'repo-mcp-blocked'
  | 'target-not-found'
  | 'mcp-enabled'
  | 'mcp-disabled'
  | 'mcp-already-disabled'
  | 'mcp-config-missing'
  | 'mcp-name-unsupported'
  | 'mcp-not-active'
  | 'mcp-paused'
  | 'mcp-resumed'
  | 'mcp-not-paused'
  | 'mcp-deleted'
  | 'mcp-auto-approve-on'
  | 'mcp-auto-approve-off'
  | 'skill-enabled'
  | 'skill-already-enabled'
  | 'skill-disabled'
  | 'skill-already-disabled'
  | 'skill-source-missing'
  | 'skill-linked-elsewhere'
  | 'skill-paused'
  | 'skill-nothing-to-pause'
  | 'skill-resumed'
  | 'skill-paused-copy-missing'
  | 'skill-deleted'
  | 'skill-nothing-to-delete'

export interface ActionOutcome {
  ok: boolean
  code: ActionCode
  params: Params
}

export interface ActionResult extends ActionOutcome {
  /** A fresh scan after the action ran; null when nothing was attempted (guard, bad input). */
  snapshot: SonarSnapshot | null
}

export interface OpenResult {
  opened: boolean
  /** `no-workspace`, `outside-workspaces` or `error`. */
  reason: string | null
}

declare module 'orca' {
  interface PluginRequests {
    'sonar.getSnapshot': { input: { force: boolean }; output: SonarSnapshot }
    'sonar.openMatrix': { input: null; output: OpenResult }
    'sonar.openFile': { input: { path: string }; output: OpenResult }
    'sonar.setMcpScope': { input: { name: string; scope: ScopeTag }; output: ActionResult }
    'sonar.runMcpScope': { input: null; output: ActionResult }
    'sonar.cleanDeadPaths': { input: null; output: ActionResult }
    'sonar.trashOrphanProfile': { input: { profileId: string }; output: ActionResult }
    'sonar.trashHiddenWorktrees': { input: null; output: ActionResult }
    'sonar.trashSkill': { input: { filePath: string }; output: ActionResult }
    'sonar.purgeSkillTrash': { input: null; output: ActionResult }
    'sonar.toggleRepoMcp': { input: { repoPath: string; mcpName: string; allow: boolean }; output: ActionResult }
    'sonar.toggleToolMcp': { input: { targetId: string; mcpName: string; enable: boolean }; output: ActionResult }
    'sonar.pauseMcp': { input: { mcpName: string }; output: ActionResult }
    'sonar.resumeMcp': { input: { mcpName: string }; output: ActionResult }
    'sonar.deleteMcp': { input: { mcpName: string }; output: ActionResult }
    'sonar.setMcpPermission': { input: { mcpName: string; autoApprove: boolean }; output: ActionResult }
    'sonar.toggleToolSkill': { input: { targetId: string; skillName: string; enable: boolean }; output: ActionResult }
    'sonar.toggleRepoSkill': { input: { repoPath: string; skillName: string; enable: boolean }; output: ActionResult }
    'sonar.pauseSkill': { input: { skillName: string }; output: ActionResult }
    'sonar.resumeSkill': { input: { skillName: string }; output: ActionResult }
    'sonar.deleteSkill': { input: { skillName: string }; output: ActionResult }
  }
  interface PluginPanelEvents {
    'sonar.updated': SonarSnapshot
  }
}
