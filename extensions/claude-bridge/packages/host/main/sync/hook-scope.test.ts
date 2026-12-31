import { expect, it, vi } from 'vitest'
import { testHome } from '../sources/home.test-support'
import { initBridgeState } from '../bridge-state'
import { verifyCodexToolHook, verifyPluginCommand } from '../hooks/verify-codex-tool-hook'
import type { HookExecuteRequest } from '../hooks/executor'
import { getPendingHookApproval, hookApprovalOf } from './hook-approvals'
import { approvedProjectHooks, projectHookOwner } from './project-hooks'
import { hashPluginHook, scopedToolHookPlugins } from './plugin-hooks'

vi.mock('../live-pages', () => ({ livePages: () => [] }))

const { put, at } = testHome()
const handler = { type: 'command', command: 'sample-label' }
const group = { matcher: 'Read', hooks: [handler] }
const hooks = { PreToolUse: [group] }
const store = 'profile/plugin-hook-approvals.json'

it('separates project and user copies and asks again for a new revision or wider engine scope', async () => {
  initBridgeState(at('profile'))
  const id = 'sample@local'
  const user = at('version-one')
  const project = at('version-two')
  const cwd = at('chat')
  for (const folder of ['version-one', 'version-two']) {
    put(`${folder}/.claude-plugin/plugin.json`, { name: 'sample' })
    put(`${folder}/.codex-plugin/plugin.json`, { name: 'sample', hooks })
  }
  const install = (version: string) => put('.kbridge/plugins/installed_plugins.json', {
    version: 2, plugins: { [id]: [{ scope: 'user', installPath: user, version },
      { scope: 'project', projectPath: cwd, installPath: project }] },
  })
  install('1')
  put('.kbridge/settings.json', { enabledPlugins: { [id]: true } })
  put(store, { [id]: [hashPluginHook('PreToolUse', group.matcher, handler)] })
  const review = await getPendingHookApproval(id, user)
  expect(review?.hooks).toHaveLength(2)
  const [first, second] = review!.hooks
  expect(first!.installation).toContain(user)
  expect(second!.installation).toContain(cwd)
  expect(second!.hash).not.toBe(first!.hash)
  expect(first!.engines).toEqual(['codex'])
  put(store, { [id]: [first!.hash] })
  const req = { engine: 'codex', event: 'PreToolUse', command: handler.command, pluginId: id, timeoutMs: 1000 } as HookExecuteRequest
  const declaration = { source: 'plugin' as const, matcher: group.matcher, handler }
  await expect(verifyCodexToolHook(req, declaration)).resolves.toBe(user)
  await expect(verifyCodexToolHook(req, declaration, cwd)).rejects.toThrow()
  await expect(verifyPluginCommand(req)).resolves.toBe(user)
  await expect(verifyPluginCommand(req, cwd)).rejects.toThrow()
  await expect(verifyPluginCommand({ ...req, engine: 'other' })).rejects.toThrow()
  await expect(verifyCodexToolHook({ ...req, engine: 'other' }, declaration)).rejects.toThrow()
  expect((await scopedToolHookPlugins(cwd))[0]?.hooks).toEqual({})
  put(store, { [id]: [first!.hash, second!.hash] })
  expect(await getPendingHookApproval(id, user)).toBeNull()
  await expect(verifyPluginCommand(req, cwd)).resolves.toBe(project)
  install('2')
  await expect(verifyCodexToolHook(req, declaration)).rejects.toThrow()
  install('1')
  put('version-one/.claude-plugin/plugin.json', { name: 'sample', hooks })
  expect((await scopedToolHookPlugins())[0]?.hooks).toEqual({})
  expect((await getPendingHookApproval(id, user))?.hooks[0]?.hash).not.toBe(first!.hash)
})

it('one reviewed occurrence is published once across both settings files', async () => {
  initBridgeState(at('profile'))
  const owner = projectHookOwner(at('chat'))
  for (const file of ['settings.json', 'settings.local.json']) put(`chat/.claude/${file}`, { hooks })
  const [review] = await hookApprovalOf(owner)
  expect(review?.hooks).toHaveLength(1)
  put(store, { [owner]: [review!.hooks[0]!.hash] })
  expect(await approvedProjectHooks(at('chat'))).toEqual(hooks)
})
