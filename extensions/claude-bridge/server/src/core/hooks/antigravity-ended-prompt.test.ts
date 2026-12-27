// agy keeps a message whose prompt hook ended the turn and names no reason: the
// chat does, every time, and the same text sent again meets its hooks again.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { antigravityUserHooks, registerAntigravityHooks } from './antigravity-hooks'
import { clearHookNotices, hookNoticeEntries } from './hook-notices'
import { clearSession } from './registry'

const state = vi.hoisted(() => ({ root: '', dispatch: vi.fn() }))
vi.mock('./dispatcher', () => ({ dispatchHook: state.dispatch }))
vi.mock('../sync/storage', () => ({
  getUserSyncDir: (owner: string) => path.join(state.root, owner, 'user'),
  getProjectSyncDir: (owner: string) => path.join(state.root, owner, 'project'),
}))
beforeEach(() => {
  state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ended-'))
  const settings = path.join(state.root, 'alice', 'user', 'settings.json')
  fs.mkdirSync(path.dirname(settings), { recursive: true })
  const hooks = { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'check' }] }] }
  fs.writeFileSync(settings, JSON.stringify({ hooks }))
})
afterEach(() => {
  clearSession('alice')
  clearHookNotices('alice')
  fs.rmSync(state.root, { recursive: true, force: true })
})

it('names the reason of every refused message and asks the hook about the next one', async () => {
  const session = {
    id: 'alice',
    bearerHash: 'alice',
    tokenId: 'owner-a',
    cwd: '/project',
    launchConfig: { codexHookProtocol: 1 },
  } as PtySession
  registerAntigravityHooks(session)
  state.dispatch.mockResolvedValue({ exitCode: 2, outcome: 'success', stdout: '', stderr: 'No secrets' })
  const prompt = { conversationId: 'native-a', lastUserInput: 'refuse me' }
  const ended = { terminationBehavior: 'terminate' }
  expect(await antigravityUserHooks(session, 'PreInvocation', prompt)).toEqual(ended)
  expect(await antigravityUserHooks(session, 'PreInvocation', prompt)).toEqual(ended)
  expect(state.dispatch).toHaveBeenCalledTimes(2)
  const notices = hookNoticeEntries(session.id)
  expect(notices).toHaveLength(2)
  expect(notices[0]).toMatchObject({ level: 'warning', content: expect.stringContaining(': No secrets.') })
  expect(new Set(notices.map((entry) => entry.uuid)).size).toBe(2)
})
