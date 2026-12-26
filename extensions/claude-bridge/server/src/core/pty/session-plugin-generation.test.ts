import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const live = vi.hoisted(() => ({ sessions: [] as { settingsDir: string }[] }))
vi.mock('./session-core', () => ({ getAllSessions: () => live.sessions }))
vi.mock('../logging', () => ({ warnLog: vi.fn(), debugLog: vi.fn() }))

import { getUserSyncDir } from '../sync/storage'
import { getSessionPluginDirs } from './session-plugin-args'
import { linkSessionPlugins } from './session-plugin-generation'

const owner = '1234567890abcdef'
let root: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-plugin-generation-'))
  vi.stubEnv('BRIDGE_SYNC_BASE', path.join(root, 'sync'))
  live.sessions = []
})
afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

/** Publishes as an upload does: a new tree takes the place of the old one. */
function publish(text: string | undefined) {
  const user = getUserSyncDir(owner)
  fs.rmSync(user, { recursive: true, force: true })
  if (text === undefined) return
  const plugin = path.join(user, 'plugins', 'demo')
  fs.mkdirSync(path.join(plugin, '.claude-plugin'), { recursive: true })
  fs.writeFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), '{"name":"demo"}')
  fs.writeFileSync(path.join(plugin, 'text.md'), text)
}
async function start(name: string) {
  const settingsDir = path.join(root, 'sessions', name)
  await linkSessionPlugins(settingsDir, owner, undefined)
  return settingsDir
}
const text = (settingsDir: string) =>
  getSessionPluginDirs(settingsDir).map((dir) => fs.readFileSync(path.join(dir, 'text.md'), 'utf8'))
const generations = () => fs.readdirSync(path.join(root, 'sync', 'plugin-generations'))

it('keeps one copy for all sessions of the same plugins, and each session on the ones it started with', async () => {
  publish('one')
  const [a, b] = await Promise.all([start('a'), start('b')])
  expect([text(a), text(b)]).toEqual([['one'], ['one']])
  expect(generations()).toHaveLength(1)
  publish('two')
  const c = await start('c')
  expect([text(a), text(c)]).toEqual([['one'], ['two']])
  publish('one')
  expect(text(await start('c'))).toEqual(['one'])
  expect(generations()).toHaveLength(2)
})

it('replaces the copy an earlier version left in a chat, and leaves nothing without plugins', async () => {
  const old = path.join(root, 'sessions', 'old', '.bridge-plugins', 'demo')
  fs.mkdirSync(old, { recursive: true })
  fs.writeFileSync(path.join(old, 'stale.md'), 'stale')
  publish('one')
  const settingsDir = await start('old')
  expect(text(settingsDir)).toEqual(['one'])
  expect(fs.existsSync(path.join(old, 'stale.md'))).toBe(false)
  publish(undefined)
  await start('old')
  expect(getSessionPluginDirs(settingsDir)).toEqual([])
  expect(generations()).toHaveLength(1)
})

it('removes a copy once no session runs with it', async () => {
  publish('one')
  live.sessions = [{ settingsDir: await start('running') }]
  publish('two')
  await start('ended')
  const past = new Date(Date.now() - 2 * 60 * 60 * 1000)
  for (const name of generations()) fs.utimesSync(path.join(root, 'sync', 'plugin-generations', name), past, past)
  publish('three')
  const last = await start('last')
  await vi.waitFor(() => expect(generations()).toHaveLength(2))
  expect([text(path.join(root, 'sessions', 'running')), text(last)]).toEqual([['one'], ['three']])
})
