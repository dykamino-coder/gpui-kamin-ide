import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { antigravityUserHooks, registerAntigravityHooks } from './antigravity-hooks'
import { codexToolCall, registerCodexToolHooks } from './codex-tool-hooks'
import { dispatchHook } from './dispatcher'
import { clearHookNotices, hookNoticeEntries } from './hook-notices'
import { clearSession } from './registry'

// A tool call past the background hooks of each relay: none of them holds it,
// changes it or forbids it, on any client.
const paths = vi.hoisted(() => ({ home: '' }))
vi.mock('../sync/storage', () => ({
  getUserSyncDir: () => path.join(paths.home, 'user'),
  getProjectSyncDir: () => path.join(paths.home, 'project'),
  syncTurnedOff: () => false,
}))
vi.mock('./dispatcher', () => ({ dispatchHook: vi.fn() }))

const id = 'tools'
const later = (extra: object = {}) => ({ type: 'command', command: 'later', async: true, ...extra })
const chat = (protocol?: number) =>
  ({ id, bearerHash: 'owner', cwd: '/work', launchConfig: { codexHookProtocol: protocol } }) as PtySession
function declare(hooks: object) {
  for (const folder of ['user', 'project']) fs.mkdirSync(path.join(paths.home, folder), { recursive: true })
  fs.writeFileSync(path.join(paths.home, 'project', 'codex-tool-hooks.json'), '[]')
  fs.writeFileSync(path.join(paths.home, 'user', 'settings.json'), JSON.stringify({ hooks }))
}

/** One `Bash` call through the engine's relay: whether it ran, and its result as the model gets it. */
const relays = {
  async codex(session: PtySession) {
    session.engine = 'codex'
    registerCodexToolHooks(session)
    const call = codexToolCall(session, 'Bash', { command: 'ls', run_in_background: true })
    if (!call) return { refused: undefined, result: 'files' }
    const refused = await call.before(async () => 'no question was expected')
    return { refused, result: await call.after('files') }
  },
  async antigravity(session: PtySession) {
    session.engine = 'antigravity'
    registerAntigravityHooks(session)
    const native = { conversationId: 'c', toolCall: { id: 'call', name: 'mcp_bridge_Bash', args: { command: 'ls' } } }
    const before = await antigravityUserHooks(session, 'PreToolUse', native)
    const after = await antigravityUserHooks(session, 'PostToolUse', native)
    return { refused: before.reason, result: after.overwriteResult ?? 'files' }
  },
}

beforeEach(() => {
  paths.home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-background-'))
  // Never answers: a call that waited for it would not finish.
  vi.mocked(dispatchHook)
    .mockReset()
    .mockReturnValue(new Promise(() => {}))
})
afterEach(() => {
  clearSession(id)
  clearHookNotices(id)
  fs.rmSync(paths.home, { recursive: true, force: true })
})

describe.each(Object.entries(relays))('%s', (_engine, call) => {
  it('a tool call goes on while its background hooks run', async () => {
    declare({
      PreToolUse: [{ matcher: 'Bash', hooks: [later(), later({ async: undefined, asyncRewake: true })] }],
      PostToolUse: [{ matcher: 'Bash', hooks: [later()] }],
    })
    expect(await call(chat(1))).toEqual({ refused: undefined, result: 'files' })
    expect(vi.mocked(dispatchHook).mock.calls.map(([, , payload]) => payload.hook_event_name)).toEqual([
      'PreToolUse',
      'PreToolUse',
      'PostToolUse',
    ])
    expect(hookNoticeEntries(id)).toEqual([])
  })

  it('a background hook that cannot run is reported and refuses nothing', async () => {
    declare({ PreToolUse: [{ matcher: 'Bash', hooks: [later({ if: 'unsupported(???' })] }] })
    expect(await call(chat(1))).toEqual({ refused: undefined, result: 'files' })
    expect(dispatchHook).not.toHaveBeenCalled()
    const [notice] = hookNoticeEntries(id)
    expect(notice?.content).toContain('cannot be evaluated safely')
    expect(notice?.content).not.toContain('remain blocked')
  })

  it('a client too old to verify the hook is reported, and the tool runs', async () => {
    declare({ PreToolUse: [{ matcher: 'Bash', hooks: [later()] }] })
    expect(await call(chat())).toEqual({ refused: undefined, result: 'files' })
    expect(dispatchHook).not.toHaveBeenCalled()
    expect(hookNoticeEntries(id)[0]?.content).toContain('update KaminIDE')
  })
})
