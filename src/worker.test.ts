import * as fs from 'node:fs'
import * as path from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { ActionResult } from './protocol.ts'
import { emptySnapshot, useTempHome, writeFile } from './test-support.ts'
import * as worker from './worker.ts'

const idleHost = { 'workspace.list': { workspaces: [], truncated: false }, 'agents.list': { agents: [] } }

function hostWithWorkspace(state: 'working' | 'done') {
  const workspace = {
    id: 'w1',
    kind: 'folder',
    name: 'w1',
    path: '/tmp/sonar-w1',
    branch: null,
    hostId: 'local',
    status: { state, unread: false, terminalCount: 1, lastActivityAt: null }
  }
  return { ...idleHost, 'workspace.list': { workspaces: [workspace], truncated: false } }
}

async function mount(results: Record<string, unknown>, snapshot = emptySnapshot()) {
  const host = mockHost({ results, storage: { 'sonar.snapshot.v1': snapshot as never } })
  return mountWorker({ default: worker.default }, { host })
}

test('a recent cached snapshot is returned without scanning', async () => {
  useTempHome()
  const mounted = await mount(idleHost, emptySnapshot({ durationMs: 4242 }))
  const snapshot = await mounted.request('sonar.getSnapshot', { force: false })
  assert.equal(snapshot.durationMs, 4242)
})

test('the write guard blocks writes while any workspace has an agent mid-turn', async () => {
  const home = useTempHome()
  const config = writeFile(path.join(home, '.claude.json'), JSON.stringify({ projects: { '/gone': {} } }))
  const mounted = await mount(hostWithWorkspace('working'))
  const result = (await mounted.request('sonar.cleanDeadPaths', null)) as ActionResult
  assert.equal(result.code, 'guard-blocked')
  assert.equal(result.snapshot, null)
  assert.deepEqual(JSON.parse(fs.readFileSync(config, 'utf8')), { projects: { '/gone': {} } })
})

test('the write guard blocks writes while a Claude config lock is held', async () => {
  const home = useTempHome()
  writeFile(path.join(home, '.claude.json'), '{}')
  writeFile(path.join(home, '.claude.json.lock'), '')
  const mounted = await mount(idleHost)
  const result = (await mounted.request('sonar.cleanDeadPaths', null)) as ActionResult
  assert.equal(result.code, 'guard-blocked')
  assert.deepEqual(result.params, { agents: 0, locks: 1 })
})

test('with the guard clear, stale project paths are removed with a backup', async () => {
  const home = useTempHome()
  const config = writeFile(path.join(home, '.claude.json'), JSON.stringify({ projects: { '/gone': {}, [home]: {} } }))
  const mounted = await mount(hostWithWorkspace('done'))
  const result = (await mounted.request('sonar.cleanDeadPaths', null)) as ActionResult
  assert.equal(result.code, 'dead-paths-cleaned')
  assert.deepEqual(result.params, { removed: 1, files: 1 })
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(config, 'utf8')).projects), [home])
  assert.ok(fs.readdirSync(home).some((f) => f.startsWith('.claude.json.sonar-bak-')))
  assert.ok(result.snapshot, 'a fresh snapshot comes back')
})

test('tool toggles only write to targets listed in the snapshot', async () => {
  const home = useTempHome()
  const outside = path.join(home, 'not-a-config.json')
  const mounted = await mount(idleHost)
  const input = { targetId: `claude:${outside}`, mcpName: 'x', enable: true }
  const result = (await mounted.request('sonar.toggleToolMcp', input)) as ActionResult
  assert.equal(result.code, 'target-not-found')
  assert.ok(!fs.existsSync(outside))
})

test('scope overrides reject values other than work, personal and shared', async () => {
  useTempHome()
  const mounted = await mount(idleHost)
  const result = (await mounted.request('sonar.setMcpScope', { name: 'x', scope: 'unknown' })) as ActionResult
  assert.equal(result.code, 'invalid-input')
  assert.equal(mounted.host.data().storage['sonar.scopeOverrides.v1'], undefined)
})
