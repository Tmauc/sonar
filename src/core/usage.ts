// 30-day MCP tool and skill call counts, estimated from recent agent transcripts.
// ponytail: regex over raw JSONL tails, not a JSON parse; counts are approximate by design.
import * as fs from 'node:fs'
import * as path from 'node:path'
import { CODEX_DIR } from './paths.ts'

const USAGE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
const MAX_TRANSCRIPTS = 120
const MAX_BYTES_PER_TRANSCRIPT = 2 * 1024 * 1024
const MCP_CALL_PATTERN = /"name"\s*:\s*"mcp__([a-zA-Z0-9_-]+)__/g
const SKILL_CALL_PATTERN = /"skill"\s*:\s*"([a-zA-Z0-9_.:-]+)"/g

export interface CallStats {
  count: number
  lastAt: number
}

export interface UsageStats {
  mcpCalls: Map<string, CallStats>
  skillCalls: Map<string, CallStats>
}

function recordCall(stats: Map<string, CallStats>, key: string, at: number): void {
  const previous = stats.get(key)
  if (!previous) stats.set(key, { count: 1, lastAt: at })
  else {
    previous.count += 1
    previous.lastAt = Math.max(previous.lastAt, at)
  }
}

function listRecentTranscripts(claudeHomes: string[], cutoffMs: number): { file: string; mtimeMs: number }[] {
  const found: { file: string; mtimeMs: number }[] = []
  const consider = (file: string) => {
    try {
      const { mtimeMs } = fs.statSync(file)
      if (mtimeMs >= cutoffMs) found.push({ file, mtimeMs })
    } catch {
      // Vanished or unreadable: skip.
    }
  }
  for (const home of claudeHomes) {
    const projectsDir = path.join(home, 'projects')
    let projects: fs.Dirent[] = []
    try {
      projects = fs.readdirSync(projectsDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const project of projects) {
      if (!project.isDirectory()) continue
      const projectDir = path.join(projectsDir, project.name)
      try {
        for (const name of fs.readdirSync(projectDir)) {
          if (name.endsWith('.jsonl')) consider(path.join(projectDir, name))
        }
      } catch {
        // Unreadable project folder: skip.
      }
    }
  }
  consider(path.join(CODEX_DIR(), 'history.jsonl'))
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_TRANSCRIPTS)
}

/** The last `MAX_BYTES_PER_TRANSCRIPT` of a file: transcripts grow at the end. */
function readTail(file: string): string {
  const fd = fs.openSync(file, 'r')
  try {
    const size = fs.fstatSync(fd).size
    const length = Math.min(size, MAX_BYTES_PER_TRANSCRIPT)
    const buffer = Buffer.alloc(length)
    fs.readSync(fd, buffer, 0, length, size - length)
    return buffer.toString('utf8')
  } finally {
    fs.closeSync(fd)
  }
}

export function scanUsage(claudeHomes: string[], now = Date.now()): UsageStats {
  const mcpCalls = new Map<string, CallStats>()
  const skillCalls = new Map<string, CallStats>()
  for (const { file, mtimeMs } of listRecentTranscripts(claudeHomes, now - USAGE_WINDOW_MS)) {
    let text: string
    try {
      text = readTail(file)
    } catch {
      continue
    }
    for (const match of text.matchAll(MCP_CALL_PATTERN)) recordCall(mcpCalls, match[1], mtimeMs)
    for (const match of text.matchAll(SKILL_CALL_PATTERN)) recordCall(skillCalls, match[1], mtimeMs)
  }
  return { mcpCalls, skillCalls }
}
