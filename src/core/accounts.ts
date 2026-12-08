// Accounts known to Orca (`orca account list`), Orca-managed Claude profiles left on disk without
// an account, and the Work/Personal scope of each account.
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { AccountEntry, ActionOutcome, ScopeTag, SonarAlert } from '../protocol.ts'
import type { SonarConfig } from './config.ts'
import { isObject, moveToTrash, type JsonObject } from './fs-safe.ts'
import {
  ANTIGRAVITY_DIR,
  CODEX_DIR,
  CURSOR_DIR,
  homeDir,
  listOrcaClaudeProfileIds,
  orcaClaudeProfileHome,
  orcaClaudeProfilesRoot
} from './paths.ts'

/** Mailbox providers that are personal by nature. Any other domain stays `unknown` unless configured. */
const CONSUMER_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com',
  'googlemail.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'proton.me',
  'protonmail.com',
  'yahoo.com',
  'yahoo.fr',
  'fastmail.com',
  'hey.com',
  'gmx.com',
  'aol.com',
  'orange.fr',
  'free.fr',
  'laposte.net'
])
const ORPHAN_ID_PREFIX_LENGTH = 8
/** Folder names Orca gives Claude profiles. */
const PROFILE_ID_PATTERN = /^[a-zA-Z0-9_-]{8,64}$/

/** A Claude home Sonar reads MCP servers, skills and usage from. */
export interface ClaudeHome {
  path: string
  label: string
  scope: ScopeTag
  /** The `.claude.json` that belongs to this home. */
  configFile: string
  orphan: boolean
}

export interface AccountScan {
  accounts: AccountEntry[]
  claudeHomes: ClaudeHome[]
  alerts: SonarAlert[]
}

/**
 * Scope, most explicit first: the user's `accountScopes` config, an organization name from the
 * account itself (unless it reads "personal"), a consumer mailbox domain, else `unknown`.
 */
export function inferAccountScope(
  email: string,
  orgName: string | null,
  config: Pick<SonarConfig, 'accountScopes'>
): { scope: ScopeTag; orgName: string | null } {
  const cleanOrg = orgName?.trim() || null
  const configured = config.accountScopes[email.toLowerCase()]
  if (configured) return { scope: configured, orgName: configured === 'work' ? cleanOrg : null }
  if (cleanOrg && !/personal/i.test(cleanOrg)) return { scope: 'work', orgName: cleanOrg }
  const domain = email.includes('@') ? email.slice(email.lastIndexOf('@') + 1).toLowerCase() : ''
  if (CONSUMER_EMAIL_DOMAINS.has(domain)) return { scope: 'personal', orgName: null }
  return { scope: 'unknown', orgName: cleanOrg }
}

function asObject(value: unknown): JsonObject {
  return isObject(value) ? value : {}
}

function asList(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.filter(isObject) : []
}

function usedPercent(window: unknown): number | null {
  const used = asObject(window).usedPercent
  return typeof used === 'number' ? used : null
}

function accountEntry(fields: Partial<AccountEntry> & Pick<AccountEntry, 'id' | 'provider' | 'email' | 'label'>): AccountEntry {
  return {
    scope: 'unknown',
    orgName: null,
    active: false,
    orphan: false,
    homePath: null,
    sessionUsedPercent: null,
    weeklyUsedPercent: null,
    ...fields
  }
}

export function collectAccounts(accountData: JsonObject | null, config: SonarConfig): AccountScan {
  const accounts: AccountEntry[] = []
  const claudeHomes: ClaudeHome[] = []
  const alerts: SonarAlert[] = []
  const claude = asObject(accountData?.claude)
  const rateLimits = asObject(accountData?.rateLimits)
  const claudeRate = asObject(rateLimits.claude)
  const activeClaudeId = typeof claude.activeAccountId === 'string' ? claude.activeAccountId : null

  const systemEmail = typeof claude.systemDefaultEmail === 'string' ? claude.systemDefaultEmail : 'System default'
  const systemHome = typeof claude.systemDefaultHome === 'string' ? claude.systemDefaultHome : path.join(homeDir(), '.claude')
  const systemScope = inferAccountScope(systemEmail, null, config)
  const systemLabel = `Claude (${systemEmail})`
  accounts.push(
    accountEntry({
      id: 'claude:system',
      provider: 'claude',
      email: systemEmail,
      label: systemLabel,
      ...systemScope,
      active: activeClaudeId === null,
      homePath: systemHome
    })
  )
  claudeHomes.push({
    path: systemHome,
    label: systemLabel,
    scope: systemScope.scope,
    configFile: path.join(homeDir(), '.claude.json'),
    orphan: false
  })

  const registeredHomes = new Set<string>()
  for (const account of asList(claude.accounts)) {
    const id = String(account.id ?? '')
    const email = String(account.email ?? id)
    const home = typeof account.home === 'string' ? account.home : null
    const active = activeClaudeId === id
    const scope = inferAccountScope(email, typeof account.organizationName === 'string' ? account.organizationName : null, config)
    const label = `Claude (${email})`
    if (home) {
      registeredHomes.add(path.resolve(home))
      claudeHomes.push({ path: home, label, scope: scope.scope, configFile: path.join(home, '.claude.json'), orphan: false })
    }
    accounts.push(
      accountEntry({
        id: `claude:${id}`,
        provider: 'claude',
        email,
        label,
        ...scope,
        active,
        homePath: home,
        // Orca reports rate limits for the active Claude account only.
        sessionUsedPercent: active ? usedPercent(claudeRate.session) : null,
        weeklyUsedPercent: active ? usedPercent(claudeRate.weekly) : null
      })
    )
  }

  for (const profileId of listOrcaClaudeProfileIds()) {
    const home = path.resolve(orcaClaudeProfileHome(profileId))
    if (!fs.existsSync(home) || registeredHomes.has(home)) continue
    const shortId = profileId.slice(0, ORPHAN_ID_PREFIX_LENGTH)
    const label = `Claude (${shortId})`
    accounts.push(
      accountEntry({ id: `claude:orphan:${profileId}`, provider: 'claude', email: `orphan:${shortId}`, label, orphan: true, homePath: home })
    )
    claudeHomes.push({ path: home, label, scope: 'unknown', configFile: path.join(home, '.claude.json'), orphan: true })
    alerts.push({
      id: `orphan-claude-${profileId}`,
      code: 'orphan-claude',
      severity: 'warning',
      category: 'orphan',
      params: { shortId, path: home },
      actionKind: 'trash-orphan',
      actionTarget: profileId,
      command: null
    })
  }

  const codexDefault = asObject(asObject(accountData?.codex).systemDefault)
  if (codexDefault.hasAuth) {
    const email = String(codexDefault.email ?? 'Codex')
    const codexRate = asObject(rateLimits.codex)
    accounts.push(
      accountEntry({
        id: 'codex:system',
        provider: 'codex',
        email,
        label: `Codex (${email})`,
        ...inferAccountScope(email, null, config),
        active: true,
        homePath: CODEX_DIR(),
        sessionUsedPercent: usedPercent(codexRate.session),
        weeklyUsedPercent: usedPercent(codexRate.weekly)
      })
    )
  }

  const antigravityRates = new Map<string, JsonObject>()
  for (const rate of asList(rateLimits.antigravityAccounts)) {
    if (typeof rate.email === 'string') antigravityRates.set(rate.email, rate)
  }
  for (const account of asList(asObject(accountData?.antigravity).accounts)) {
    const email = String(account.email ?? account.id ?? 'Antigravity')
    const rate = antigravityRates.get(email)
    const windows = asObject(rate?.rateLimits)
    accounts.push(
      accountEntry({
        id: `antigravity:${String(account.id ?? email)}`,
        provider: 'antigravity',
        email,
        label: `Antigravity (${email})`,
        ...inferAccountScope(email, null, config),
        active: Boolean(rate?.active),
        homePath: ANTIGRAVITY_DIR(),
        sessionUsedPercent: usedPercent(windows.session),
        weeklyUsedPercent: usedPercent(windows.weekly)
      })
    )
  }

  if (fs.existsSync(CURSOR_DIR())) {
    accounts.push(
      accountEntry({ id: 'cursor:local', provider: 'cursor', email: 'local', label: 'Cursor', scope: 'shared', active: true, homePath: CURSOR_DIR() })
    )
  }

  return { accounts, claudeHomes, alerts }
}

/** Moves an Orca Claude profile folder that no Orca account uses to the Trash. */
export function trashOrphanProfile(profileId: string, knownOrphanIds: ReadonlySet<string>): ActionOutcome {
  if (!PROFILE_ID_PATTERN.test(profileId) || !knownOrphanIds.has(profileId)) {
    return { ok: false, code: 'invalid-input', params: {} }
  }
  const profileDir = path.join(orcaClaudeProfilesRoot(), profileId)
  if (!fs.existsSync(profileDir)) return { ok: false, code: 'orphan-not-found', params: { id: profileId } }
  moveToTrash(profileDir, 'claude-profile')
  return { ok: true, code: 'orphan-trashed', params: { id: profileId.slice(0, ORPHAN_ID_PREFIX_LENGTH) } }
}
