// Test helpers: a throwaway HOME so tests never touch the real user's configs, and a minimal snapshot.
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { SonarSnapshot } from './protocol.ts'

/** Points HOME at a fresh temp folder and disables the Orca CLI; returns the folder. */
export function useTempHome(): string {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sonar-test-')))
  process.env.HOME = home
  process.env.ORCA_CLI_COMMAND = path.join(home, 'no-orca-cli')
  return home
}

export function writeFile(filePath: string, content: string, mode = 0o644): string {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, { mode })
  fs.chmodSync(filePath, mode)
  return filePath
}

export function emptySnapshot(overrides: Partial<SonarSnapshot> = {}): SonarSnapshot {
  return {
    generatedAt: Date.now(),
    durationMs: 1,
    hasScopeScript: false,
    detectedHarnesses: ['orca'],
    guard: { locked: false, activeAgentCount: 0, claudeLocks: [] },
    alerts: [],
    accounts: [],
    mcps: [],
    skills: [],
    plugins: [],
    scopeCoverage: [],
    hiddenWorktrees: [],
    repoStates: [],
    toolTargets: [],
    skillTargets: [],
    repoSkillStates: [],
    summary: {
      accountCount: 0,
      orphanAccountCount: 0,
      mcpCount: 0,
      leakCount: 0,
      deadPathCount: 0,
      hiddenWorktreeCount: 0,
      skillCount: 0,
      uniqueSkillCount: 0,
      duplicateSkillNames: 0,
      zombieSkillCount: 0,
      totalSkillTokens: 0,
      pluginCount: 0
    },
    ...overrides
  }
}
