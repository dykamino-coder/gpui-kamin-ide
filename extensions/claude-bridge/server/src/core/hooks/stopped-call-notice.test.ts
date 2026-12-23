import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { antigravityUserHooks, registerAntigravityHooks } from './antigravity-hooks'
import { codexToolCall, registerCodexToolHooks } from './codex-tool-hooks'
import { clearHookNotices, hookNoticeEntries } from './hook-notices'
import { clearSession, listSession, registerSessionHooks } from './registry'
import { noticeClientStoppedCall } from './stopped-call-notice'

/** A tool hook that gave no decision keeps the call from going through; the chat has to say which hook, and how it ended. */

const state = vi.hoisted(() => ({ root: '', dispatch: vi.fn() }))
vi.mock('./dispatcher', () => ({ dispatchHook: state.dispatch }))
vi.mock('../sync/storage', () => ({
  getUserSyncDir: () => path.join(state.root, 'user'),
  getProjectSyncDir: () => path.join(state.root, 'project'),
  syncTurnedOff: () => false,
}))

const ok = { exitCode: 0, outcome: 'success', stdout: '', stderr: '', durationMs: 1 }
const crashed = { ...ok, exitCode: 1, outcome: 'error', stderr: 'SYNTHETIC-SECRET stack trace' }
const guard = { type: 'command', command: 'node "C:\\my hooks\\guard.mjs" --key SYNTHETIC-SECRET' }

function chat(engine: 'claude' | 'codex' | 'antigravity', events = ['PreToolUse', 'PostToolUse']): PtySession {
  const hooks = Object.fromEntries(events.map((event) => [event, [{ matcher: 'Read', hooks: [guard] }]]))
  fs.writeFileSync(path.join(state.root, 'user', 'settings.json'), JSON.stringify({ hooks }))
  const session = {
    id: 'chat',
    bearerHash: 'owner',
    cwd: '/project',
    engine,
    host: { tools: [], platform: 'linux', place: 'the client host', hookOperations: ['pre-tool', 'post-tool'] },
    launchConfig: { codexHookProtocol: 1 },
  } as unknown as PtySession
  if (engine === 'codex') registerCodexToolHooks(session)
  if (engine === 'antigravity') registerAntigravityHooks(session)
  return session
}
const notices = () => hookNoticeEntries('chat').map((entry) => (entry as { content?: unknown }).content)

/** One Bridge Read call through the engine's own relay: what stopped it before and after it ran. */
async function call(session: PtySession): Promise<{ before: string; after: string }> {
  if (session.engine === 'codex') {
    const relay = codexToolCall(session, 'Read', {})!
    return {
      before: (await relay.before(async () => undefined)) ?? '',
      after: JSON.stringify(await relay.after({ content: [] })),
    }
  }
  const native = { conversationId: 'native', toolCall: { id: 'read', name: 'mcp_bridge_Read', args: {} } }
  return {
    before: JSON.stringify(await antigravityUserHooks(session, 'PreToolUse', native)),
    after: JSON.stringify(await antigravityUserHooks(session, 'PostToolUse', native)),
  }
}

beforeEach(() => {
  state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'stopped-call-'))
  for (const dir of ['user', 'project']) fs.mkdirSync(path.join(state.root, dir))
  fs.writeFileSync(path.join(state.root, 'project', 'codex-tool-hooks.json'), '[]')
  state.dispatch.mockReset().mockResolvedValue(ok)
})
afterEach(() => {
  clearSession('chat')
  clearHookNotices('chat')
  fs.rmSync(state.root, { recursive: true, force: true })
})

describe.each(['codex', 'antigravity'] as const)('a broken tool hook on %s', (engine) => {
  it('still stops the call, and the chat names the hook, its event and its exit code once', async () => {
    const session = chat(engine)
    state.dispatch.mockResolvedValue(crashed)
    const { before, after } = await call(session)
    expect(before).toMatch(/not run|deny/)
    expect(after).toContain('withheld')
    await call(session)
    const pre =
      'Hook PreToolUse (user) "guard.mjs" failed with exit code 1: the tool was not run, because this hook must check it.'
    const post =
      'Hook PostToolUse (user) "guard.mjs" failed with exit code 1: the tool ran, but its result was withheld from the model, because this hook must check it.'
    expect(notices()).toEqual([pre, post])
    expect(JSON.stringify(notices())).not.toContain('SYNTHETIC-SECRET')
  })

  it.each([
    [{ ...ok, exitCode: 124, outcome: 'timeout' }, 'timed out'],
    [{ ...ok, stdout: '{broken' }, 'gave an invalid answer'],
    [{ ...crashed, receipt: 'unacknowledged' }, 'gave no answer because the client is not connected'],
    [
      { ...crashed, stderr: 'The local command hook is disabled, changed, or has not been approved in this profile.' },
      'was not run because it is disabled, changed or not approved on the client',
    ],
  ])('tells how it ended: %j', async (result, how) => {
    const session = chat(engine, ['PreToolUse'])
    state.dispatch.mockResolvedValue(result)
    await call(session)
    expect(notices()).toEqual([
      `Hook PreToolUse (user) "guard.mjs" ${how}: the tool was not run, because this hook must check it.`,
    ])
  })

  it.each([
    ['passes', ok],
    ['refuses the call itself', { ...ok, exitCode: 2, outcome: 'error', stderr: 'not allowed here' }],
    ['is cancelled with its chat', { ...ok, exitCode: 130, outcome: 'cancelled' }],
  ])('says nothing when the hook %s', async (_name, result) => {
    const session = chat(engine)
    state.dispatch.mockResolvedValue(result)
    await call(session)
    expect(notices()).toEqual([])
  })
})

describe('a hook the client ran on the result', () => {
  const report = (hookId: string, run: object) => ({ ran: [{ hookId, outcome: 'success', exitCode: 0, ...run }] })
  const withheld = 'the tool ran, but its result was withheld from the model, because this hook must check it.'

  it('is reported like one the server ran', () => {
    const session = chat('codex')
    const id = listSession('chat').find((hook) => hook.event === 'PostToolUse')!.id
    noticeClientStoppedCall(session, report(id, {}))
    noticeClientStoppedCall(session, report(id, { outcome: 'error', exitCode: 2 }))
    noticeClientStoppedCall(session, report('unknown', { outcome: 'error', exitCode: 1 }))
    noticeClientStoppedCall(session, 'not a report')
    expect(notices()).toEqual([])
    noticeClientStoppedCall(session, report(id, { invalid: true }))
    noticeClientStoppedCall(session, report(id, { outcome: 'timeout', exitCode: 124 }))
    noticeClientStoppedCall(session, report(id, { outcome: 'timeout', exitCode: 124 }))
    expect(notices()).toEqual([
      `Hook PostToolUse (user) "guard.mjs" gave an invalid answer: ${withheld}`,
      `Hook PostToolUse (user) "guard.mjs" timed out: ${withheld}`,
    ])
  })

  it("on Claude is reported only for a plugin hook: the CLI goes on without the user's own", () => {
    const session = chat('claude')
    const register = (source: Parameters<typeof registerSessionHooks>[2]) => {
      const hooks = { PostToolUse: [{ matcher: 'Read', hooks: [guard] }] } as Parameters<typeof registerSessionHooks>[1]
      return [...registerSessionHooks('chat', hooks, source).values()][0]!.id
    }
    noticeClientStoppedCall(session, report(register({ kind: 'user' }), { outcome: 'error', exitCode: 1 }))
    expect(notices()).toEqual([])
    const plugin = register({ kind: 'plugin', pluginId: 'checks@local', manifestPath: '' })
    noticeClientStoppedCall(session, report(plugin, { outcome: 'error', exitCode: 1 }))
    expect(notices()).toEqual([
      `Hook PostToolUse (plugin checks@local) "guard.mjs" failed with exit code 1: ${withheld}`,
    ])
  })
})
