// A plugin the person has removed has no say in the chats that are open: the
// server may still name its hooks until the upload reaches it.
import fs from 'node:fs'
import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
vi.mock('../live-pages', () => ({ livePages: () => [] }))
vi.mock('../plugin-monitors', () => ({ handleMonitorTriggerCommand: async () => false }))
const uploads = vi.hoisted(() => ({
  resetSyncTimers: vi.fn(), refreshComponents: vi.fn(),
  syncUserData: vi.fn(async () => ({ ok: true })),
  syncProjectData: vi.fn(async (_url: string, _token: string, folder: string) => ({ ok: folder !== 'broken' })),
}))
vi.mock('../sync/sync-client', () => uploads)
vi.mock('../plugin-lsp', () => ({ pluginLspManager: { restart: vi.fn() }, setPluginLspProjectResolver: vi.fn() }))
vi.mock('../plugins/monitors/page', () => ({ setMonitorsWindow: vi.fn() }))
vi.mock('../plugins/unused-copies', () => ({ removeUnusedCopies: async () => {} }))

import { PluginRuntime } from '../../plugin-runtime'
import { initBridgeState } from '../bridge-state'
import { uninstallPlugin } from '../plugins/operations'
import { testHome } from '../sources/home.test-support'
import { hookScope } from '../sync/hook-scope'
import { hashPluginHook } from '../sync/plugin-hooks'
import { kaminTabPorts } from '../ws/kaminide-tab'

const { put, at } = testHome()
const id = 'guard@local'
const folder = '.kbridge/plugins/cache/local/guard/1'
const list = '.kbridge/plugins/installed_plugins.json'
const handler = { type: 'command', command: process.execPath, args: ['${CLAUDE_PLUGIN_ROOT}/check.cjs'], timeout: 20 }
const hooks = { PreToolUse: [{ matcher: 'Read', hooks: [handler] }] }

/** What each engine's server side sends for the same hook. */
const asks = {
  claude: {},
  codex: { codexToolHook: { source: 'plugin', matcher: 'Read', handler } },
}
const run = (extra: object = {}, cwd?: string) => kaminTabPorts.runHook({
  type: 'hook:execute', requestId: 'r', sessionId: 's', hookId: 'h', event: 'PreToolUse', pluginId: id,
  command: handler.command, args: handler.args, timeoutMs: 20_000, payload: {}, ...extra,
} as never, cwd as never, 'tab')

beforeEach(async () => {
  initBridgeState(at('profile'))
  put(`${folder}/.claude-plugin/plugin.json`, { name: 'guard', hooks })
  put(`${folder}/check.cjs`, "process.stderr.write('not this file'); process.exit(2)")
  const row = { scope: 'user', installPath: at(folder), version: '1' }
  put(list, { version: 2, plugins: { [id]: [row] } })
  put('.kbridge/settings.json', { enabledPlugins: { [id]: true } })
  put('profile/plugin-hook-approvals.json', { [id]: [hashPluginHook('PreToolUse', 'Read', handler, await hookScope(row))] })
})

it.each(Object.entries(asks))('a hook named the way of %s decides until its plugin is removed, and then says nothing', async (_way, ask) => {
  expect(await run(ask)).toMatchObject({ exitCode: 2, stderr: 'not this file' })
  await uninstallPlugin(id)
  expect(fs.existsSync(at(folder))).toBe(false)
  expect(await run(ask)).toMatchObject({ exitCode: 0, outcome: 'success', stdout: '' })
})

it.each(Object.entries(asks))('and says nothing once its plugin is turned off (%s)', async (_way, ask) => {
  put('.kbridge/settings.json', { enabledPlugins: { [id]: false } })
  expect(await run(ask)).toMatchObject({ exitCode: 0, outcome: 'success' })
})

it('a run whose files went with the plugin does not count as failed; its refusal does count', async () => {
  const takenMeanwhile = (code: number) => put(`${folder}/check.cjs`,
    `require('node:fs').writeFileSync(${JSON.stringify(at(list))}, '{"version":2,"plugins":{}}'); process.exit(${code})`)
  takenMeanwhile(1)
  expect(await run()).toMatchObject({ exitCode: 0, outcome: 'success' })
  put(list, { version: 2, plugins: { [id]: [{ scope: 'user', installPath: at(folder), version: '1' }] } })
  takenMeanwhile(2)
  expect(await run()).toMatchObject({ exitCode: 2 })
})

it('a plugin that is listed but lost its files, or a list that cannot be read, still stops the call', async () => {
  fs.rmSync(at(folder), { recursive: true })
  await expect(run()).rejects.toThrow('no longer approved')
  put(list, '{ broken')
  await expect(run()).rejects.toThrow('no longer approved')
})

it('a plugin of another project is not one of this chat', async () => {
  put(list, { version: 2, plugins: { [id]: [{ scope: 'project', projectPath: at('other'), installPath: at(folder) }] } })
  expect(await run({}, at('chat'))).toMatchObject({ exitCode: 0, outcome: 'success' })
})

it('a change of a plugin is uploaded with the folder of every open chat, whatever happens to one of them', async () => {
  const tabs = { getDistinctCwds: () => ['broken', 'one', 'two'], listTabs: () => [] }
  const config = { get: () => ({ serverUrl: 'ws://bridge', token: 't' }) }
  const runtime = new PluginRuntime({} as never, tabs as never, config as never, { initAll: vi.fn() } as never)
  await runtime.reload()
  expect(uploads.syncUserData).toHaveBeenCalledOnce()
  expect(uploads.syncProjectData.mock.calls.map(([, , cwd]) => cwd)).toEqual(['broken', 'one', 'two'])
})