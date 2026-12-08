// Optional user configuration in `~/.sonar/config.json`. It is the only source of Work/Personal
// classification beyond account metadata: Sonar ships no organization names or domains.
//
// {
//   "scopeRoots": { "work": ["~/Work"], "personal": ["~/Personal"] },
//   "accountScopes": { "me@example.com": "personal" },
//   "scopeScript": "~/bin/apply-mcp-scope"
// }
import * as path from 'node:path'
import type { ScopeTag } from '../protocol.ts'
import { isObject, readJsonOrNull } from './fs-safe.ts'
import { expandHome, SONAR_DIR } from './paths.ts'

export type RepoScope = 'work' | 'personal'

export interface SonarConfig {
  /** Folders whose Git repositories belong to each scope. */
  scopeRoots: Record<RepoScope, string[]>
  /** Account email (lowercase) → scope, overriding the inferred one. */
  accountScopes: Record<string, ScopeTag>
  /** Executable that applies per-repo MCP deny rules; run by the "apply scope" action. */
  scopeScript: string | null
}

const SCOPE_TAGS: readonly ScopeTag[] = ['work', 'personal', 'shared', 'unknown']

export function isScopeTag(value: unknown): value is ScopeTag {
  return typeof value === 'string' && (SCOPE_TAGS as readonly string[]).includes(value)
}

export function sonarConfigPath(): string {
  return path.join(SONAR_DIR(), 'config.json')
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').map(expandHome) : []
}

export function readSonarConfig(): SonarConfig {
  const raw = readJsonOrNull(sonarConfigPath()) ?? {}
  const roots = isObject(raw.scopeRoots) ? raw.scopeRoots : {}
  const accountScopes: Record<string, ScopeTag> = {}
  if (isObject(raw.accountScopes)) {
    for (const [email, scope] of Object.entries(raw.accountScopes)) {
      if (isScopeTag(scope)) accountScopes[email.toLowerCase()] = scope
    }
  }
  return {
    scopeRoots: { work: stringList(roots.work), personal: stringList(roots.personal) },
    accountScopes,
    scopeScript: typeof raw.scopeScript === 'string' && raw.scopeScript.trim() ? expandHome(raw.scopeScript.trim()) : null
  }
}
