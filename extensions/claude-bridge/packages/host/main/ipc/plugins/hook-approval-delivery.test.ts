import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('vscode', () => ({}))
vi.mock('../../plugins/effective-manifest', async importOriginal => ({
  ...await importOriginal<typeof import('../../plugins/effective-manifest')>(),
  readEffectivePluginManifest: async () => ({
    hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'echo synthetic-review' }] }] },
  }),
}))

import { BrowserWindow, registerShimWindow, unregisterShimWindow } from '@kaminide/host-compat'
import { initBridgeState } from '../../bridge-state'
import {
  announceHookReview, getPendingHookApproval, hookApprovalOf, listPendingHookApprovals, putOffHookReview, requestHookApproval, requestProjectHookApproval,
} from '../../sync/hook-approvals'
import { publishedProjectHooks, watchOpenedProjects } from '../../sync/project-hooks'

let root: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(process.env.KAMIN_TEST_EVIDENCE_ROOT ?? os.tmpdir(), 'hook-delivery-'))
  initBridgeState(root)
})
afterEach(() => {
  for (const sink of [...BrowserWindow.getAllWindows()]) unregisterShimWindow(sink)
  fs.rmSync(root, { recursive: true, force: true })
})

function sink(destroyed = false) {
  const window = { isDestroyed: () => destroyed, webContents: { send: vi.fn() } }
  registerShimWindow(window)
  return window.webContents.send
}

it('delivers repeated approval requests to Chat even when Customize registered first', async () => {
  const customize = sink()
  const disposed = sink(true)
  const chat = sink()
  const anotherChat = sink()
  const pending = await getPendingHookApproval('sample@local', root)
  expect(pending?.hooks).toHaveLength(1)
  await requestHookApproval('sample@local', root)
  await requestHookApproval('sample@local', root)
  for (const send of [customize, chat, anotherChat]) {
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith('plugin-hooks:awaiting-approval', pending)
  }
  expect(disposed).not.toHaveBeenCalled()
})

it('does not prompt any sink for an already reviewed hook', async () => {
  const chat = sink()
  const pending = await getPendingHookApproval('sample@local', root)
  fs.writeFileSync(path.join(root, 'plugin-hook-approvals.json'), JSON.stringify({
    'sample@local': pending!.hooks.map(hook => hook.hash),
  }))
  await requestHookApproval('sample@local', root)
  expect(chat).not.toHaveBeenCalled()
})

it('keeps a review that was put off for every page, until the hooks are others', async () => {
  const chat = sink()
  const pending = await getPendingHookApproval('sample@local', root)
  putOffHookReview('sample@local', pending!.hooks.map(({ hash }) => hash))
  expect(await getPendingHookApproval('sample@local', root), 'it still waits').toEqual({ ...pending, later: true })
  await requestHookApproval('sample@local', root)
  expect(chat).not.toHaveBeenCalled()
  putOffHookReview('sample@local', ['another'])
  await requestHookApproval('sample@local', root)
  expect(chat).toHaveBeenCalledOnce()
})

it('tells every open page that a review was saved', () => {
  const [customize, disposed, chat] = [sink(), sink(true), sink()]
  announceHookReview('sample@local')
  for (const send of [customize, chat]) expect(send.mock.calls).toEqual([['plugin-hooks:reviewed', 'sample@local']])
  expect(disposed).not.toHaveBeenCalled()
})
it('asks about the hooks of an opened project until they are reviewed, and again when one changes', async () => {
  const chat = sink()
  let asked: Promise<void> | undefined
  watchOpenedProjects((owner) => { asked = requestProjectHookApproval(owner) })
  const publish = async () => { const text = await publishedProjectHooks(root); await asked; return text }
  const settings = path.join(root, '.claude', 'settings.json')
  const store = path.join(root, 'plugin-hook-approvals.json')
  const declare = (command: string, more = {}) =>
    fs.writeFileSync(settings, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] }, ...more }))
  fs.mkdirSync(path.dirname(settings))
  declare('echo one')
  expect(await publish()).toBeUndefined()
  expect(await publish()).toBeUndefined() // not asked twice about the same
  const [pending] = await listPendingHookApprovals()
  expect(chat.mock.calls).toEqual([['plugin-hooks:awaiting-approval', pending]])
  expect(pending!.pluginId).toContain('project:')

  fs.writeFileSync(store, JSON.stringify({ [pending!.pluginId]: [pending!.hooks[0]!.hash] }))
  expect(JSON.parse((await publish())!).hooks.Stop[0].hooks[0].command).toBe('echo one')
  expect(await listPendingHookApprovals()).toEqual([])
  expect(await hookApprovalOf(pending!.pluginId)).toHaveLength(1)

  declare('echo two')
  expect(await publish()).toBeUndefined()
  expect(chat).toHaveBeenCalledTimes(2)
  // Written by hand: a wrong entry is left out, the rest still publishes.
  fs.writeFileSync(settings, JSON.stringify({ hooks: { Stop: [null, 'x', { command: 'echo' }], Start: 1 } }))
  expect(await publish()).toBeUndefined()
  expect(await listPendingHookApprovals()).toEqual([])
  declare('echo two', { disableAllHooks: true })
  expect(await publish()).toBeUndefined()
  expect(await listPendingHookApprovals()).toEqual([])
})
