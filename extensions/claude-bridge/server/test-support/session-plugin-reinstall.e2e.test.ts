import { chat, knows, port, teach } from '../src/core/pty/session-three-engines.test-support'
import { state } from '../src/core/pty/session-test-server.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { tokenHash } from '@kamin/bridge-host/sync-namespace'
import { afterEach, expect, it, vi } from 'vitest'
import { endTestSessions } from './end-sessions'
import { getSession } from '../src/core/pty/session-core'
import { pluginsPending } from '../src/core/pty/session-plugin-change'
import { sessionPolicyChanged } from '../src/core/pty/session-use'
import { initBridgeState } from '@kamin/bridge-host/main/bridge-state'
import { installFolder, uninstallPlugin } from '@kamin/bridge-host/main/plugins/operations'
import { buildPluginSnapshots } from '@kamin/bridge-host/main/sync/plugin-snapshot'

vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

afterEach(endTestSessions)

async function install(skill = 'A', hook = 'A', description = 'A', version = '1.0.0', reverse = false) {
  const source = path.join(state.home, 'source')
  const put = (file: string, value: string) => {
    const target = path.join(source, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, value)
  }
  put('.claude-plugin/plugin.json', JSON.stringify({ name: 'fruit', description, version: '1.0.0' }))
  put('skills/read/SKILL.md', 'Read ${CLAUDE_PLUGIN_ROOT} ' + skill)
  const modules = ['./a.mjs', './b.mjs']
  put('hooks/hooks.json', JSON.stringify({ modules: reverse ? modules.reverse() : modules }))
  put('hooks/a.mjs', 'export const name = "' + hook + '"')
  put('hooks/b.mjs', 'export const name = "B"')
  const { key, cacheDir } = await installFolder({ name: 'fruit', source, version })
  const plugins = await buildPluginSnapshots()
  expect(plugins[key]?.sourceRoot).toBe(cacheDir)
  expect(plugins[key]?.skills?.['read/SKILL.md']).toContain(cacheDir)
  expect(plugins[key]?.files?.['hooks/a.mjs']).toBeDefined()
  await publish(plugins)
  return { cacheDir, key, plugins }
}

async function publish(plugins: Awaited<ReturnType<typeof buildPluginSnapshots>>) {
  const response = await fetch(`http://127.0.0.1:${port}/api/sync/${tokenHash('tok-a')}/user`, {
    method: 'POST',
    headers: { Authorization: 'Bearer tok-a', 'Content-Type': 'application/json' },
    body: JSON.stringify({ plugins }),
  })
  expect(response.status).toBe(200)
}

it('keeps a chat through real reinstalls and reloads one-byte changes to launch inputs', async () => {
  initBridgeState(path.join(state.home, '.kbridge', 'state'))
  const first = await install()
  const client = await chat('claude')
  await teach(client, 'claude', 'apple')
  const id = client.frames.find((f) => f.type === 'session:created')!.sessionId
  const session = getSession(id)!
  session.pendingElicitations.set('q', {} as never)
  expect((await install()).cacheDir).toBe(first.cacheDir)
  expect(pluginsPending(session)).toBe(false)
  const originalPath = path.join(first.cacheDir, 'skills/read/SKILL.md')
  await uninstallPlugin(first.key)
  expect(fs.existsSync(originalPath)).toBe(false)
  expect((await install()).cacheDir).toBe(first.cacheDir)
  expect(fs.readFileSync(originalPath, 'utf8')).toContain('Read')
  expect(pluginsPending(session)).toBe(false)
  await install('A', 'A', 'A', '2.0.0')
  expect(pluginsPending(session)).toBe(false)
  for (const changed of [
    ['B', 'A', 'A'],
    ['A', 'B', 'A'],
    ['A', 'A', 'B'],
  ]) {
    await install(...changed)
    expect(pluginsPending(session)).toBe(true)
    await publish(first.plugins)
    expect(pluginsPending(session)).toBe(false)
  }
  await install('A', 'A', 'A', '1.0.0', true)
  expect(pluginsPending(session)).toBe(true)
  await publish(first.plugins)
  expect(pluginsPending(session)).toBe(false)
  expect(getSession(id)).toBe(session)
  expect(client.frames.some((f) => f.hibernation)).toBe(false)
  const from = client.frames.length
  await install('B')
  session.pendingElicitations.clear()
  sessionPolicyChanged(id)
  await client.next((f) => f.hibernation === 'asleep', 3000, from)
  await knows(client, 'claude', id, 'apple')
  client.close()
}, 60_000)
