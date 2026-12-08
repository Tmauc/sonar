// Line-based reading and editing of the `[mcp_servers.*]` tables in Codex's `config.toml`.
// ponytail: not a TOML parser; handles the table layout Codex writes (bare or quoted names,
// sub-tables such as `.env`). Swap in a real parser if inline-table servers show up.

/** Names Sonar can write as a bare TOML key; anything else is refused rather than mis-quoted. */
export const CODEX_BARE_NAME_PATTERN = /^[A-Za-z0-9_-]+$/
const TABLE_HEADER_PATTERN = /^\s*\[/
const SERVER_HEADER_PATTERN = /^\s*\[\s*mcp_servers\.(?:"([^"]+)"|([A-Za-z0-9_-]+))(\.[^\]]*)?\s*\]\s*(?:#.*)?$/

export interface CodexServer {
  name: string
  transport: 'stdio' | 'http'
}

/** The server a table header belongs to (`[mcp_servers.x]` or `[mcp_servers.x.env]`), or null. */
function serverOfHeader(line: string): { name: string; isSubTable: boolean } | null {
  if (line.trimStart().startsWith('[[')) return null
  const match = line.match(SERVER_HEADER_PATTERN)
  return match ? { name: match[1] ?? match[2], isSubTable: Boolean(match[3]) } : null
}

export function parseCodexMcpServers(toml: string): CodexServer[] {
  const servers = new Map<string, CodexServer>()
  let current: CodexServer | null = null
  for (const line of toml.split(/\r?\n/)) {
    if (TABLE_HEADER_PATTERN.test(line)) {
      const header = serverOfHeader(line)
      current = header ? (servers.get(header.name) ?? { name: header.name, transport: 'stdio' }) : null
      if (current && header && !header.isSubTable) servers.set(current.name, current)
      continue
    }
    if (current && /^\s*url\s*=/.test(line)) current.transport = 'http'
  }
  return Array.from(servers.values())
}

/** Removes a server's table and sub-tables; returns the new text and the removed lines (for restore). */
export function removeCodexMcpServer(toml: string, name: string): { text: string; removedBlock: string | null } {
  const kept: string[] = []
  const removed: string[] = []
  let inServer = false
  for (const line of toml.split(/\r?\n/)) {
    if (TABLE_HEADER_PATTERN.test(line)) inServer = serverOfHeader(line)?.name === name
    ;(inServer ? removed : kept).push(line)
  }
  if (removed.length === 0) return { text: toml, removedBlock: null }
  return {
    text: kept.join('\n').replace(/\n{3,}/g, '\n\n'),
    removedBlock: removed.join('\n').trim()
  }
}

/** Appends a server table to the end of the file. */
export function appendCodexMcpBlock(toml: string, block: string): string {
  const base = toml.trimEnd()
  return `${base}${base ? '\n\n' : ''}${block.trim()}\n`
}

/** Builds a Codex server table from a Claude/Cursor-style JSON config; null when it has no command or url. */
export function serializeCodexMcpServer(name: string, config: Record<string, unknown>): string | null {
  const lines = [`[mcp_servers.${name}]`]
  if (typeof config.command === 'string') {
    lines.push(`command = ${JSON.stringify(config.command)}`)
    if (Array.isArray(config.args)) lines.push(`args = ${JSON.stringify(config.args.map(String))}`)
    const env = config.env && typeof config.env === 'object' ? Object.entries(config.env as Record<string, unknown>) : []
    const stringEnv = env.filter((entry): entry is [string, string] => typeof entry[1] === 'string' && CODEX_BARE_NAME_PATTERN.test(entry[0]))
    if (stringEnv.length > 0) {
      lines.push('', `[mcp_servers.${name}.env]`, ...stringEnv.map(([key, value]) => `${key} = ${JSON.stringify(value)}`))
    }
  } else if (typeof config.url === 'string') {
    lines.push(`url = ${JSON.stringify(config.url)}`)
  } else {
    return null
  }
  return lines.join('\n')
}
