import * as fs from 'node:fs'
import * as path from 'node:path'
import { assert, test } from 'orca/testing'
import type { ToolTarget } from '../protocol.ts'
import { useTempHome, writeFile } from '../test-support.ts'
import { inferAccountScope } from './accounts.ts'
import { parseCodexMcpServers, removeCodexMcpServer } from './codex-toml.ts'
import { moveToTrash, readJsonForUpdate, UnreadableConfigError, writeJsonAtomic } from './fs-safe.ts'
import { setToolMcp } from './mcp.ts'

const claudeTarget = (configPath: string): ToolTarget => ({
  id: `claude:${configPath}`,
  label: 'Claude',
  harness: 'claude',
  scope: 'personal',
  configPath,
  activeMcps: [],
  readonly: false
})

test('a config that does not parse is never rewritten', () => {
  const home = useTempHome()
  const file = writeFile(path.join(home, '.claude.json'), '{ "mcpServers": { "a": {} }, // hand edit\n}')
  assert.throws(() => readJsonForUpdate(file), (err) => err instanceof UnreadableConfigError)
  assert.throws(() => setToolMcp(claudeTarget(file), 'a', false, null), (err) => err instanceof UnreadableConfigError)
  assert.match(fs.readFileSync(file, 'utf8'), /hand edit/)
})

test('atomic writes keep the file mode, follow symlinks and keep a bounded set of backups', () => {
  const home = useTempHome()
  const real = writeFile(path.join(home, 'dotfiles', 'claude.json'), '{"n":0}', 0o600)
  const link = path.join(home, '.claude.json')
  fs.symlinkSync(real, link)
  for (let n = 1; n <= 12; n += 1) writeJsonAtomic(link, { n }, { backup: true })
  assert.ok(fs.lstatSync(link).isSymbolicLink(), 'the symlink is preserved')
  assert.equal(fs.statSync(real).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(fs.readFileSync(real, 'utf8')), { n: 12 })
  const files = fs.readdirSync(path.dirname(real))
  assert.equal(files.filter((f) => f.includes('.sonar-bak-')).length, 10)
  assert.ok(!files.some((f) => f.includes('.sonar-tmp-')), 'no temp file left')
})

test('disabling then re-enabling an MCP restores its exact config and keeps other keys', () => {
  const home = useTempHome()
  const config = { command: 'npx', args: ['server'], env: { TOKEN: 'x' } }
  const file = writeFile(path.join(home, '.claude.json'), JSON.stringify({ theme: 'dark', mcpServers: { github: config } }))
  const off = setToolMcp(claudeTarget(file), 'github', false, null)
  assert.equal(off.outcome.code, 'mcp-disabled')
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers, {})
  const on = setToolMcp(claudeTarget(file), 'github', true, off.removed)
  assert.equal(on.outcome.code, 'mcp-enabled')
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { theme: 'dark', mcpServers: { github: config } })
})

test('Codex tables are parsed with sub-tables and removed as a restorable block', () => {
  const toml = [
    'model = "x"',
    '[mcp_servers.alpha]',
    'command = "a"',
    '[mcp_servers.alpha.env]',
    'KEY = "v"',
    '[mcp_servers."beta.io"]',
    'url = "https://example.com"',
    '[profiles.default]',
    'model = "y"'
  ].join('\n')
  assert.deepEqual(parseCodexMcpServers(toml), [
    { name: 'alpha', transport: 'stdio' },
    { name: 'beta.io', transport: 'http' }
  ])
  const { text, removedBlock } = removeCodexMcpServer(toml, 'alpha')
  assert.equal(removedBlock, '[mcp_servers.alpha]\ncommand = "a"\n[mcp_servers.alpha.env]\nKEY = "v"')
  assert.match(text, /\[profiles\.default\]\nmodel = "y"/)
  assert.deepEqual(parseCodexMcpServers(text).map((s) => s.name), ['beta.io'])
})

test('scope comes from user config, then account metadata, then consumer domains', () => {
  const config = { accountScopes: { 'me@corp.example': 'personal' as const } }
  assert.equal(inferAccountScope('Me@Corp.example', 'Corp', config).scope, 'personal')
  assert.deepEqual(inferAccountScope('dev@corp.example', 'Corp', config), { scope: 'work', orgName: 'Corp' })
  assert.equal(inferAccountScope('dev@corp.example', "Dev's Personal", config).scope, 'unknown')
  assert.equal(inferAccountScope('someone@gmail.com', null, config).scope, 'personal')
  assert.equal(inferAccountScope('someone@custom.example', null, config).scope, 'unknown')
})

test('deletions go to the Trash, never away', () => {
  const home = useTempHome()
  const folder = path.join(home, 'skills', 'old')
  writeFile(path.join(folder, 'SKILL.md'), 'name: old')
  const dest = moveToTrash(folder, 'skill')
  assert.ok(!fs.existsSync(folder))
  assert.ok(fs.existsSync(path.join(dest, 'SKILL.md')))
})
