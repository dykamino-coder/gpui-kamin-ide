import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { listSession, clearSession } from './registry'
import { antigravityUserHooks, invalidateAntigravityHookPolicy, registerAntigravityHooks } from './antigravity-hooks'
import { restartAntigravityHooks } from './antigravity-restarts'
import { clearHookNotices, hookNoticeEntries } from './hook-notices'
import { applyBasePromptUpdate } from '../pty/instruction-note'
import { hookOffer, noteClientRan } from './call-offer'

const state = vi.hoisted(() => ({ root: '', dispatch: vi.fn() }))
vi.mock('./dispatcher', () => ({ dispatchHook: state.dispatch }))
vi.mock('../sync/storage', () => ({
  getUserSyncDir: (owner: string) => path.join(state.root, owner, 'user'),
  getProjectSyncDir: (owner: string) => path.join(state.root, owner, 'project'),
}))
const session = () =>
  ({
    id: 'alice',
    bearerHash: 'alice',
    tokenId: 'owner-a',
    cwd: '/project',
    launchConfig: { codexHookProtocol: 1 },
  }) as PtySession
const write = (file: string, data: unknown) => {
  const target = path.join(state.root, 'alice', file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, JSON.stringify(data))
}
const command = (command: string, extra = {}) => ({ type: 'command', command, ...extra })
const tool = {
  conversationId: 'native-a',
  toolCall: { id: 'read-a', name: 'mcp_bridge_Read', args: { file_path: '/project/a' } },
}

beforeEach(() => {
  state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hooks-'))
  state.dispatch.mockReset().mockResolvedValue({ exitCode: 0, outcome: 'success', stdout: '', stderr: '' })
})
afterEach(() => {
  clearSession('alice')
  clearSession('bob')
  clearHookNotices('alice')
  clearHookNotices('bob')
  fs.rmSync(state.root, { recursive: true, force: true })
})

it('adds rules once on startup and after an observed reset with or without a native start', async () => {
  write('user/settings.json', { hooks: { SessionStart: [{ hooks: [command('rules')] }] } })
  const own = session()
  registerAntigravityHooks(own)
  state.dispatch.mockImplementation(async (_session, _hook, payload) => ({
    exitCode: 0,
    outcome: 'success',
    stdout: '',
    stderr: '',
    jsonOutput: { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'rules-' + payload.source } },
  }))
  const prompt = { conversationId: 'native-a', lastUserInput: 'hello' }
  const rules = (source: string) => ({ injectSteps: [{ systemMessage: { systemMessage: 'rules-' + source } }] })
  expect(await antigravityUserHooks(own, 'SessionStart', prompt)).toEqual(rules('startup'))
  restartAntigravityHooks(own, 'native-a', 'compact')
  expect(await antigravityUserHooks(own, 'PreInvocation', { conversationId: 'child' })).toEqual({})
  expect(await antigravityUserHooks(own, 'PreInvocation', prompt)).toEqual(rules('compact'))
  expect(await antigravityUserHooks(own, 'PreInvocation', prompt)).toEqual({})
  restartAntigravityHooks(own, 'native-a', 'resume')
  expect(await antigravityUserHooks(own, 'SessionStart', prompt)).toEqual(rules('resume'))
  expect(await antigravityUserHooks(own, 'PreInvocation', prompt)).toEqual({})
  restartAntigravityHooks(own, 'native-b', 'clear')
  expect(await antigravityUserHooks(own, 'PreInvocation', { conversationId: 'native-b' })).toEqual(rules('clear'))
  expect(state.dispatch).toHaveBeenCalledTimes(4)
})

it.each(['before', 'after'])('injects one set of rules for a native start %s the reset observation', async (order) => {
  write('user/settings.json', { hooks: { SessionStart: [{ hooks: [command('rules')] }] } })
  const own = session()
  registerAntigravityHooks(own)
  state.dispatch.mockResolvedValue({ exitCode: 0, outcome: 'success', stdout: 'RULE-X', stderr: '' })
  const run = (event: string) => antigravityUserHooks(own, event, { conversationId: 'new', lastUserInput: 'hi' })
  const frames = []
  if (order === 'before') frames.push(await run('SessionStart'))
  restartAntigravityHooks(own, 'new', 'clear')
  frames.push(await run('PreInvocation'))
  if (order === 'after') frames.push(await run('SessionStart'))
  frames.push(await run('PreInvocation'))
  expect(state.dispatch).toHaveBeenCalledOnce()
  expect(JSON.stringify(frames).match(/RULE-X/g)).toHaveLength(1)
})

it('defers slow startup rules to the same conversation without cancelling the hook', async () => {
  write('user/settings.json', { hooks: { SessionStart: [{ hooks: [command('rules')] }] } })
  const own = session()
  registerAntigravityHooks(own)
  const hook = Promise.withResolvers<unknown>()
  state.dispatch.mockReturnValueOnce(hook.promise)
  vi.useFakeTimers()
  try {
    const run = (id: string) => antigravityUserHooks(own, 'PreInvocation', { conversationId: id })
    restartAntigravityHooks(own, 'main', 'clear')
    await vi.advanceTimersByTimeAsync(4800)
    const first = run('main')
    await vi.advanceTimersByTimeAsync(200)
    expect(await first).toEqual({})
    hook.resolve({ exitCode: 0, outcome: 'success', stdout: 'later', stderr: '' })
    await vi.advanceTimersByTimeAsync(0)
    expect(await run('child')).toEqual({})
    expect(await run('main')).toEqual({ injectSteps: [{ systemMessage: { systemMessage: 'later' } }] })
    expect(await run('main')).toEqual({})
  } finally {
    vi.useRealTimers()
  }
})

it('passes the final tool result to a relayed post hook', async () => {
  write('user/settings.json', { hooks: { PostToolUse: [{ matcher: 'Read', hooks: [command('review')] }] } })
  const own = session()
  registerAntigravityHooks(own)
  await antigravityUserHooks(own, 'PreToolUse', tool)
  await antigravityUserHooks(own, 'PostToolUse', { ...tool, result: 'published snapshot' })
  expect(state.dispatch).toHaveBeenCalledOnce()
  expect(state.dispatch.mock.calls[0]![2]).toMatchObject({ tool_response: 'published snapshot' })
})

it('ignores settings once across a changed upload and preserves plugin ownership', async () => {
  write('user/settings.json', {
    hooks: { PreToolUse: [{ matcher: 'Read', hooks: [command('user', { once: true })] }] },
  })
  write('user/plugins.json', [
    {
      id: 'checks@local',
      sourceRoot: '/client/plugin',
      hooks: {
        PreToolUse: [{ matcher: 'Read', hooks: [command('plugin')] }],
      },
    },
  ])
  const own = session()
  registerAntigravityHooks(own)
  await antigravityUserHooks(own, 'PreToolUse', tool)
  write('user/settings.json', {
    hooks: { PreToolUse: [{ matcher: 'Read', hooks: [command('user', { once: true }), command('second')] }] },
  })
  registerAntigravityHooks(own)
  await antigravityUserHooks(own, 'PreToolUse', tool)
  const calls = state.dispatch.mock.calls.map((call) => listSession('alice').find((hook) => hook.id === call[1]))
  expect(state.dispatch).toHaveBeenCalledTimes(5)
  expect(calls.slice(-2).map((hook) => hook?.handler)).toEqual([command('second'), command('plugin')])
  const plugin = listSession('alice').find((hook) => hook.source.kind === 'plugin')!
  expect(plugin.source).toMatchObject({ kind: 'plugin', pluginId: 'checks@local' })
  expect(plugin.effectiveHost).toBe('local')
  expect(state.dispatch.mock.calls.at(-1)?.[4]).toBe('owner-a')
  registerAntigravityHooks({ ...own, id: 'bob', bearerHash: 'bob' })
  await antigravityUserHooks({ ...own, id: 'bob', bearerHash: 'bob' }, 'PreToolUse', tool)
  expect(state.dispatch).toHaveBeenCalledTimes(5)
})

it('deduplicates prompt notifications and defers post-tool context without replacing the result', async () => {
  write('user/settings.json', {
    hooks: {
      UserPromptSubmit: [{ hooks: [command('prompt')] }],
      PostToolUse: [{ matcher: 'Read', hooks: [command('post')] }],
      Stop: [{ hooks: [command('stop')] }],
    },
  })
  const own = session()
  registerAntigravityHooks(own)
  const prompt = { conversationId: 'native-a', initialNumSteps: 3, lastUserInput: 'hello' }
  await antigravityUserHooks(own, 'PreInvocation', prompt)
  await antigravityUserHooks(own, 'PreInvocation', prompt)
  await antigravityUserHooks(own, 'PreInvocation', { ...prompt, initialNumSteps: 5 })
  expect(state.dispatch).toHaveBeenCalledTimes(1)
  await antigravityUserHooks(own, 'PreToolUse', tool)
  state.dispatch.mockResolvedValueOnce({
    exitCode: 0,
    outcome: 'success',
    stdout: '',
    jsonOutput: {
      hookSpecificOutput: { additionalContext: 'POST_CONTEXT' },
    },
  })
  expect(await antigravityUserHooks(own, 'PostToolUse', tool)).toEqual({})
  expect(await antigravityUserHooks(own, 'PreInvocation', prompt)).toEqual({
    injectSteps: [{ systemMessage: { systemMessage: 'POST_CONTEXT' } }],
  })
  state.dispatch.mockResolvedValueOnce({ exitCode: 2, outcome: 'success', stdout: '', stderr: 'Keep going' })
  expect(await antigravityUserHooks(own, 'Stop', { fullyIdle: false })).toEqual({})
  expect(await antigravityUserHooks(own, 'Stop', { conversationId: 'native-a', fullyIdle: true })).toEqual({
    decision: 'continue',
    reason: 'Keep going',
  })
  await antigravityUserHooks(own, 'PreInvocation', { ...prompt, initialNumSteps: 7 })
  expect(state.dispatch).toHaveBeenCalledTimes(3)
  await antigravityUserHooks(own, 'Stop', { conversationId: 'native-a', fullyIdle: true })
  await antigravityUserHooks(own, 'PreInvocation', prompt)
  expect(state.dispatch).toHaveBeenCalledTimes(5)
})

it('admits the chat while an unsupported protective hook blocks matching tools', async () => {
  const own = session()
  write('user/settings.json', { hooks: { PreToolUse: [{ hooks: [command('remote', { host: 'server' })] }] } })
  expect(() => registerAntigravityHooks(own)).not.toThrow()
  expect(listSession(own.id)).toEqual([
    expect.objectContaining({ event: 'PreToolUse', blockedReason: expect.stringContaining('authenticated client') }),
  ])
  expect(hookNoticeEntries(own.id)).toEqual([
    expect.objectContaining({ content: expect.stringContaining('authenticated client') }),
  ])
  state.dispatch.mockResolvedValueOnce({
    exitCode: 2,
    outcome: 'error',
    stdout: '',
    stderr: 'synced commands must execute on the authenticated client',
  })
  expect(await antigravityUserHooks(own, 'PreToolUse', tool)).toEqual({
    decision: 'deny',
    reason: 'synced commands must execute on the authenticated client',
  })
  expect(await antigravityUserHooks(own, 'PreInvocation', {})).toEqual({})
  write('user/settings.json', { hooks: {} })
  registerAntigravityHooks(own)
  expect(await antigravityUserHooks(own, 'PreToolUse', tool)).toEqual({})
})

it('admits the target of a Claude to Antigravity switch with a synced SessionEnd hook', () => {
  write('user/settings.json', { hooks: { SessionEnd: [{ hooks: [command('true')] }] } })
  const target = session()
  expect(() => registerAntigravityHooks(target)).not.toThrow()
  expect(listSession(target.id)).toEqual([expect.objectContaining({ event: 'SessionEnd', bridgeHook: true })])
})

it('hands changed instructions to the next prompt once, as a system message step', async () => {
  const own = session()
  expect(applyBasePromptUpdate(own, 'Answer AGY-RULE-7 to every question.')).toBe(true)
  const first = await antigravityUserHooks(own, 'PreInvocation', { conversationId: 'native-a', lastUserInput: 'hello' })
  const steps = first.injectSteps as { systemMessage: { systemMessage: string } }[]
  expect(steps).toHaveLength(1)
  expect(steps[0]!.systemMessage.systemMessage).toContain('Answer AGY-RULE-7 to every question.')
  expect(steps[0]!.systemMessage.systemMessage).not.toContain('<bridge-context>')
  // A later model call of the same prompt, and the next prompt, repeat nothing.
  expect(
    await antigravityUserHooks(own, 'PreInvocation', { conversationId: 'native-a', lastUserInput: 'hello' }),
  ).toEqual({})
  expect(
    (await antigravityUserHooks(own, 'PreInvocation', { conversationId: 'native-a', lastUserInput: 'next' }))
      .injectSteps,
  ).toBeUndefined()
})

it('reads hook decisions through the shared parser: ask and a changed result', async () => {
  const own = session()
  write('user/settings.json', {
    hooks: {
      PreToolUse: [{ matcher: 'Read', hooks: [command('pre')] }],
      PostToolUse: [{ matcher: 'mcp__user-tools__Read', hooks: [command('post')] }],
    },
  })
  registerAntigravityHooks(own)
  const json = (value: unknown) => ({ exitCode: 0, outcome: 'success', stdout: JSON.stringify(value), stderr: '' })
  state.dispatch.mockResolvedValueOnce(
    json({ hookSpecificOutput: { permissionDecision: 'ask', permissionDecisionReason: 'Check first' } }),
  )
  expect(await antigravityUserHooks(own, 'PreToolUse', tool)).toEqual({ decision: 'force_ask', reason: 'Check first' })
  state.dispatch.mockResolvedValueOnce(json({ hookSpecificOutput: { updatedMCPToolOutput: 'redacted' } }))
  expect(await antigravityUserHooks(own, 'PostToolUse', tool)).toMatchObject({ overwriteResult: 'redacted' })
})

it('does not run again a post hook the client already ran on the result (PP-1)', async () => {
  const own = {
    ...session(),
    engine: 'antigravity',
    host: { tools: [], platform: 'linux', place: 'the client host', hookOperations: ['pre-tool', 'post-tool'] },
  } as PtySession
  write('user/settings.json', { hooks: { PostToolUse: [{ matcher: 'Read', hooks: [command('mask')] }] } })
  registerAntigravityHooks(own)
  const offered = hookOffer(own, 'call', 'Read', tool.toolCall.args).postHooks!
  expect(offered).toEqual([
    expect.objectContaining({
      required: true,
      payload: expect.objectContaining({ tool_name: 'Read' }),
    }),
  ])
  noteClientRan(own.id, 'Read', tool.toolCall.args, { ran: [{ hookId: offered[0]!.hookId }] })
  expect(await antigravityUserHooks(own, 'PreToolUse', tool)).toEqual({})
  expect(await antigravityUserHooks(own, 'PostToolUse', tool)).toEqual({})
  await antigravityUserHooks(own, 'PreToolUse', tool)
  expect(state.dispatch).not.toHaveBeenCalled()
  await antigravityUserHooks(own, 'PostToolUse', tool)
  expect(state.dispatch).toHaveBeenCalledOnce()
})

it('a plugin removed during a turn neither stops the turn nor the call its hook was checking', async () => {
  const plugin = (id: string) => ({
    id: `${id}@local`,
    sourceRoot: id,
    hooks: { PreToolUse: [{ matcher: 'Read', hooks: [command(id)] }] },
  })
  const own = session()
  write('user/plugins.json', [plugin('gone'), plugin('stays')])
  registerAntigravityHooks(own)
  const failed = { exitCode: 1, outcome: 'error', stdout: '', stderr: 'its files are gone' }
  state.dispatch.mockImplementationOnce(async () => {
    write('user/plugins.json', [plugin('stays')])
    invalidateAntigravityHookPolicy(own)
    return failed
  })
  const result = { ...tool, result: 'text' }
  expect(await antigravityUserHooks(own, 'PreToolUse', tool)).toEqual({})
  expect(await antigravityUserHooks(own, 'PostToolUse', result)).toEqual({})
  expect(await antigravityUserHooks(own, 'PreToolUse', tool)).toEqual({})
  expect(state.dispatch).toHaveBeenCalledTimes(3)
  // A hook that comes is another policy: the calls wait for it, as before.
  write('user/plugins.json', [plugin('stays'), plugin('new')])
  invalidateAntigravityHookPolicy(own)
  expect(await antigravityUserHooks(own, 'PreToolUse', tool)).toMatchObject({ decision: 'deny' })
})
