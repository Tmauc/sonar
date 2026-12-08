// Fast Write Guard: before Sonar mutates any user config, make sure no agent is mid-turn and no
// Claude config lock is held. Only cheap checks (two host calls and a few `existsSync`), no scan.
import * as fs from 'node:fs'
import type { OrcaWorkerApi } from 'orca/worker'
import type { ActiveSessionGuard } from '../protocol.ts'
import { allClaudeConfigFiles } from './paths.ts'

/** `agents.list` states of an agent that may be writing its config right now. */
const BUSY_AGENT_STATES: ReadonlySet<string> = new Set(['working', 'blocked'])
/** `workspace.list` status states of a workspace whose agent is mid-turn or awaiting a permission. */
const BUSY_WORKSPACE_STATES: ReadonlySet<string> = new Set(['working', 'permission'])

export function findClaudeConfigLocks(configFiles: string[] = allClaudeConfigFiles()): string[] {
  return configFiles.map((file) => `${file}.lock`).filter((lock) => fs.existsSync(lock))
}

/**
 * Busy agents Orca knows about: every workspace's status (all workspaces) and the focused
 * workspace's agents. Host failures count as zero so the guard never blocks on a missing API;
 * the lock-file check still applies.
 */
export async function countBusyAgents(host: OrcaWorkerApi['host']): Promise<number> {
  const [workspaces, agents] = await Promise.all([
    host.call('workspace.list', { includeStatus: true }).catch(() => null),
    host.call('agents.list').catch(() => null)
  ])
  const busyWorkspaces = (workspaces?.workspaces ?? []).filter(
    (w) => w.status && BUSY_WORKSPACE_STATES.has(w.status.state)
  ).length
  const busyFocusedAgents = (agents?.agents ?? []).filter((a) => BUSY_AGENT_STATES.has(a.state)).length
  return Math.max(busyWorkspaces, busyFocusedAgents)
}

export async function checkWriteGuard(host: OrcaWorkerApi['host']): Promise<ActiveSessionGuard> {
  const [activeAgentCount, claudeLocks] = [await countBusyAgents(host), findClaudeConfigLocks()]
  return { locked: activeAgentCount > 0 || claudeLocks.length > 0, activeAgentCount, claudeLocks }
}
