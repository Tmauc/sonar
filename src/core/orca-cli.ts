// Reads Orca state that the host API does not expose (accounts, MCP servers, skills, plugins,
// repositories) through the `orca` CLI's `--json` output.
import { execFile } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** Documented last resort when neither ORCA_CLI_COMMAND nor PATH provides the CLI (default macOS install). */
const MACOS_APP_CLI = '/Applications/Orca.app/Contents/Resources/bin/orca'
const CLI_TIMEOUT_MS = 15_000
const CLI_MAX_OUTPUT_BYTES = 10 * 1024 * 1024

function findOnPath(binary: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue
    const candidate = path.join(dir, binary)
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

export function resolveOrcaCli(): string {
  const fromEnv = process.env.ORCA_CLI_COMMAND?.trim()
  if (fromEnv) return fromEnv
  return findOnPath('orca') ?? (fs.existsSync(MACOS_APP_CLI) ? MACOS_APP_CLI : 'orca')
}

/** Runs `orca <args> --json` and returns its `result`, or null on any failure. */
export async function runOrcaJson<T>(args: string[]): Promise<T | null> {
  try {
    const { stdout } = await execFileAsync(resolveOrcaCli(), [...args, '--json'], {
      timeout: CLI_TIMEOUT_MS,
      maxBuffer: CLI_MAX_OUTPUT_BYTES
    })
    const jsonStart = stdout.indexOf('{')
    if (jsonStart === -1) return null
    const parsed = JSON.parse(stdout.slice(jsonStart)) as { ok?: boolean; result?: T }
    return parsed.ok && parsed.result ? parsed.result : null
  } catch {
    return null
  }
}
