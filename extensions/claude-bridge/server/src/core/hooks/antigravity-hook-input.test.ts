import { testDirectorySync } from '../../../test-support/test-directory.mts'
// Antigravity's UserPromptSubmit input carries the typed text, as Claude
// Code's does (live acceptance 1.0.180, K4): Antigravity reports the input it
// was given, which holds Bridge's signed context in front of the user's text.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { clearSession } from './registry'
import { antigravityUserHooks, registerAntigravityHooks } from './antigravity-hooks'
import { clearHookNotices } from './hook-notices'
import { withLeadingContextBlock } from '../engine/handoff'

const state = vi.hoisted(() => ({ root: '', dispatch: vi.fn() }))
vi.mock('./dispatcher', () => ({ dispatchHook: state.dispatch }))
vi.mock('../sync/storage', () => ({
  getUserSyncDir: (owner: string) => path.join(state.root, owner, 'user'),
  getProjectSyncDir: (owner: string) => path.join(state.root, owner, 'project'),
}))

beforeEach(() => {
  state.root = testDirectorySync(path.join(os.tmpdir(), 'agy-hook-input-'))
  vi.spyOn(os, 'homedir').mockReturnValue(state.root)
  state.dispatch.mockReset().mockResolvedValue({ exitCode: 0, outcome: 'success', stdout: '', stderr: '' })
})
afterEach(() => {
  clearSession('carol')
  clearHookNotices('carol')
  vi.restoreAllMocks()
  fs.rmSync(state.root, { recursive: true, force: true })
})

it('passes the typed prompt and the conversation Antigravity names', async () => {
  const file = path.join(state.root, 'carol', 'user', 'settings.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(
    file,
    JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'log' }] }] } }),
  )
  const own = {
    id: 'carol',
    bearerHash: 'carol',
    tokenId: 'owner-c',
    engine: 'antigravity',
    cwd: '/project',
    launchConfig: { codexHookProtocol: 1 },
  } as unknown as PtySession
  registerAntigravityHooks(own)
  const given = withLeadingContextBlock('/op5user g3', 'history and instructions Bridge adds')
  await antigravityUserHooks(own, 'PreInvocation', { conversationId: 'native-g', lastUserInput: given })
  expect(state.dispatch).toHaveBeenCalledTimes(1)
  expect(state.dispatch.mock.calls[0]![2]).toMatchObject({
    hook_event_name: 'UserPromptSubmit',
    session_id: 'native-g',
    prompt: '/op5user g3',
  })
})
