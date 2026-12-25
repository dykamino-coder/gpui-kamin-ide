import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import type { WebSocket as WS } from 'ws'
import type { PtySession } from '../types/pty'
import { pendingModelNotes } from '../pty/model-notes'
import { sessions } from '../pty/session-registry'
import { callHook, takeWake, wakeText } from './background-hooks'
import { cancelSessionLocalExecs, handleLocalHookResponse } from './dispatcher'
import { hookCapability, selectEngineHooks } from './hook-capabilities'
import { clearSession, listSession, registerSessionHooks } from './registry'
import type { HookEvent, HookExecutionResult } from './types'

const state = vi.hoisted(() => ({ submit: vi.fn(), log: vi.fn() }))
vi.mock('../pty/session-calls', () => ({ submitText: state.submit }))
vi.mock('./audit-log', () => ({ appendExecution: state.log }))

/** The engines whose hooks Bridge relays. */
const relayed = ['codex', 'antigravity'] as const
const id = 'background'
const answer = (more: Partial<HookExecutionResult> = {}): HookExecutionResult => ({
  stdout: '',
  stderr: '',
  exitCode: 0,
  outcome: 'success',
  durationMs: 5,
  ...more,
})

class Client extends EventEmitter {
  readyState = 1
  readonly sent: { requestId: string; timeoutMs: number }[] = []
  send(frame: string) {
    this.sent.push(JSON.parse(frame))
  }
  close() {
    this.readyState = 3
    this.emit('close')
  }
  reply(result: HookExecutionResult) {
    handleLocalHookResponse(this, this.sent.at(-1)!.requestId, result)
  }
}
let client: Client
const session = () => sessions.get(id)!
const settled = () => new Promise((resolve) => setTimeout(resolve, 20))

function declare(engine: (typeof relayed)[number], event: HookEvent, extra: object) {
  const settings = { [event]: [{ hooks: [{ type: 'command', command: 'node later.mjs', ...extra }] }] }
  const source = { kind: 'user', client: true } as const
  registerSessionHooks(id, selectEngineHooks(engine, settings, source).hooks, source)
  const hook = listSession(id).find((entry) => entry.event === event)!
  hook.codexToolHook = true
  if (hookCapability(engine, event).mode === 'bridge') hook.bridgeHook = true
  return (payload = {}) =>
    callHook(id, hook.id, { hook_event_name: event, session_id: id, ...payload }, () => client as unknown as WS)
}

beforeEach(() => {
  client = new Client()
  sessions.set(id, { id, cwd: '/work' } as unknown as PtySession)
})
afterEach(() => {
  sessions.delete(id)
  clearSession(id)
  vi.clearAllMocks()
})

describe.each(relayed)('%s', (engine) => {
  it('starts an async hook without waiting, and its answer decides nothing', async () => {
    const run = declare(engine, 'PreToolUse', { async: true, timeout: 30 })
    expect(await run({ tool_name: 'Bash' })).toMatchObject({ exitCode: 0, outcome: 'success', stdout: '' })
    expect(client.sent).toMatchObject([{ type: 'hook:execute', command: 'node later.mjs', timeoutMs: 30_000 }])
    client.reply(
      answer({ stdout: '{"decision":"block","reason":"no","hookSpecificOutput":{"permissionDecision":"deny"}}' }),
    )
    await settled()
    expect(state.submit).not.toHaveBeenCalled()
    expect(pendingModelNotes(id)).toEqual([])
    expect(state.log).toHaveBeenCalledWith(expect.objectContaining({ event: 'PreToolUse', outcome: 'success' }))
  })

  it('gives the model what an async hook adds with the next message, once', async () => {
    const run = declare(engine, 'PostToolUse', { async: true })
    const added = { systemMessage: 'Lint is slow.', hookSpecificOutput: { additionalContext: '2 files changed' } }
    for (let call = 0; call < 2; call++) {
      await run({ tool_name: 'Edit' })
      client.reply(answer({ stdout: `checking\n${JSON.stringify(added)}\n` }))
      await settled()
    }
    expect(pendingModelNotes(id)).toEqual([
      'Lint is slow.',
      'PostToolUse:Edit hook additional context: 2 files changed',
    ])
    expect(state.submit).not.toHaveBeenCalled()
  })

  it('bounds what hooks may add before one message, and says that some was left out', async () => {
    const run = declare(engine, 'PostToolUse', { async: true })
    for (let call = 0; call < 9; call++) {
      await run({ tool_name: 'Edit' })
      client.reply(answer({ jsonOutput: { systemMessage: `${call}`.repeat(20_000) } }))
      await settled()
    }
    const notes = pendingModelNotes(id)
    expect(notes.map((note) => note.length)).toEqual([...Array(6).fill(10_000), expect.any(Number)])
    expect(notes.at(-1)).toContain('left out')
  })

  it('wakes the chat with the text of an asyncRewake hook that exits with 2, and only then', async () => {
    const run = declare(engine, 'Stop', { asyncRewake: true })
    await run()
    client.reply(answer({ exitCode: 1, outcome: 'error', stderr: 'not this one' }))
    await run()
    client.reply(answer({ exitCode: 124, outcome: 'timeout', stderr: 'killed' }))
    await settled()
    expect(state.submit).not.toHaveBeenCalled()
    expect(takeWake(session())).toBe(false)

    await run()
    client.reply(answer({ exitCode: 2, outcome: 'error', stderr: 'The build is red.\n' }))
    await vi.waitFor(() => expect(state.submit).toHaveBeenCalledOnce())
    expect(state.submit).toHaveBeenCalledWith(id, wakeText('Stop', 'The build is red.'))
    // The turn it asked for tells its own Stop hooks so, once.
    expect([takeWake(session()), takeWake(session())]).toEqual([true, false])
  })

  it('a SessionEnd hook outlives its chat, and wakes nothing', async () => {
    const run = declare(engine, 'SessionEnd', { asyncRewake: true })
    await run({ reason: 'clear' })
    cancelSessionLocalExecs(id)
    expect(state.log).not.toHaveBeenCalled()
    sessions.delete(id)
    clearSession(id)
    client.reply(answer({ exitCode: 2, outcome: 'error', stderr: 'late' }))
    await settled()
    expect(state.log).toHaveBeenCalledWith(expect.objectContaining({ event: 'SessionEnd', exitCode: 2 }))
    expect(state.submit).not.toHaveBeenCalled()
  })

  it('a client that leaves ends the wait, and later hooks are not reported as lost', async () => {
    const run = declare(engine, 'Stop', { asyncRewake: true })
    await run()
    client.close()
    await settled()
    expect(state.log).toHaveBeenCalledWith(expect.objectContaining({ event: 'Stop', outcome: 'cancelled' }))
    expect(state.submit).not.toHaveBeenCalled()
  })
})

it('waits for a hook that is not in the background', async () => {
  const run = declare('codex', 'Stop', {})
  let done = false
  const result = run().then((value) => ((done = true), value))
  await settled()
  expect(done).toBe(false)
  client.reply(answer({ exitCode: 2, outcome: 'error', stderr: 'go on' }))
  expect(await result).toMatchObject({ exitCode: 2, stderr: 'go on' })
  expect(state.submit).not.toHaveBeenCalled()
})

it('at the end of a chat whose client is away, the hook is waited for until it has started', async () => {
  const run = declare('codex', 'SessionEnd', { async: true })
  client.readyState = 0
  let done = false
  const result = run({ reason: 'other' }).then(() => (done = true))
  await settled()
  expect(done).toBe(false)
  client.readyState = 1
  await vi.waitFor(() => expect(client.sent).toHaveLength(1))
  client.reply(answer())
  expect(await result).toBe(true)
})
