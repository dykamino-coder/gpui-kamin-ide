// UserPromptExpansion for an engine whose user commands Bridge expands itself:
// the event is Bridge's own expansion of a delivered message — not a lookup of
// the command, not a second pass of the same message, and not an engine that
// expands its commands natively.
import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ root: '', dispatch: vi.fn() }))
vi.mock('./user-config-snapshot', () => ({
  userConfigSnapshot: () => ({
    user: path.join(fixture.root, 'user'),
    project: path.join(fixture.root, 'project'),
    pluginRoot: path.join(fixture.root, 'plugins'),
  }),
}))
vi.mock('../hooks/dispatcher', () => ({ dispatchHook: fixture.dispatch }))

import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { hookCapability, selectEngineHooks } from '../hooks/hook-capabilities'
import { clearSession, registerSessionHooks } from '../hooks/registry'
import type { PtySession } from '../types/pty'
import { submitTextToSession } from './session-io'
import { componentInvocation } from './user-components'
import { withoutBridgeContext } from '@kamin/bridge-submissions'
import { withoutContextBlocks } from '../engine/context-block'

type Engine = 'claude' | 'codex' | 'antigravity'
const ok = { stdout: '', stderr: '', exitCode: 0, outcome: 'success' as const, durationMs: 1 }

function session(engine: Engine): PtySession {
  return {
    id: `expansion-${engine}`,
    state: 'running',
    engine,
    bearerHash: 'owner',
    cwd: '/project',
    host: { tools: ['Read'], platform: 'linux', place: 'test' },
    ws: { readyState: 3 },
    agentInput: { submit: vi.fn() },
    mcpCallCount: 0,
    inputCount: 0,
    lastActivityAt: new Date(),
  } as unknown as PtySession
}

/** Registration as every driver does it; returns what the map refused. */
function declare(active: PtySession, engine: Engine, matcher?: string) {
  const source = { kind: 'user' as const, client: true as const }
  const settings = { UserPromptExpansion: [{ matcher, hooks: [{ type: 'command' as const, command: 'audit-log' }] }] }
  const selected = selectEngineHooks(engine, settings, source)
  const mark = capabilitiesOf(engine)?.hookMark
  for (const hook of registerSessionHooks(active.id, selected.hooks, source).values()) {
    if (hookCapability(engine, hook.event).mode === 'bridge') hook.bridgeHook = true
    if (mark) hook[mark] = true
  }
  return selected.notices
}
const inputs = () => fixture.dispatch.mock.calls.map((call) => call[2])

beforeEach(() => {
  fixture.root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-expansion-'))
  fs.mkdirSync(path.join(fixture.root, 'user', 'commands'), { recursive: true })
  fs.writeFileSync(path.join(fixture.root, 'user', 'commands', 'audit.md'), 'Audit $ARGUMENTS')
  fixture.dispatch.mockResolvedValue(ok)
})
afterEach(() => {
  for (const engine of ['claude', 'codex', 'antigravity']) clearSession(`expansion-${engine}`)
  fixture.dispatch.mockReset()
  fs.rmSync(fixture.root, { recursive: true, force: true })
})

describe.each(['codex', 'antigravity'] as const)('%s: Bridge expands the user command', (engine) => {
  it('runs the hook once per delivered message, with the command and the typed line', async () => {
    const active = session(engine)
    expect(declare(active, engine, 'audit')).toEqual([])
    submitTextToSession(active, '/audit src tests', 'message-1')
    // The same message passes delivery again while it waits for the engine.
    submitTextToSession(active, '/audit src tests', 'message-1')
    await vi.waitFor(() => expect(active.agentInput!.submit).toHaveBeenCalledTimes(1))
    expect(inputs()).toEqual([
      {
        hook_event_name: 'UserPromptExpansion',
        session_id: active.id,
        cwd: '/project',
        expansion_type: 'slash_command',
        command_name: 'audit',
        command_args: 'src tests',
        command_source: 'user',
        prompt: '/audit src tests',
      },
    ])
    // Matching retries share the first delivery.
    expect(vi.mocked(active.agentInput!.submit).mock.calls[0]![0]).toContain('Audit src tests')
    submitTextToSession(active, '/audit again', 'message-2')
    await vi.waitFor(() => expect(fixture.dispatch).toHaveBeenCalledTimes(2))
  })

  it.each([
    { ...ok, exitCode: 2, stderr: 'denied' },
    { ...ok, stdout: JSON.stringify({ decision: 'block', reason: 'denied' }) },
    { ...ok, stdout: JSON.stringify({ continue: false, stopReason: 'denied' }) },
  ])('restores blocked commands without sending their expansion or retry', async (result) => {
    const active = session(engine)
    declare(active, engine)
    const send = vi.fn()
    Object.assign(active.ws, { readyState: 1, send })
    fixture.dispatch.mockResolvedValue(result)
    submitTextToSession(active, '/audit src', 'first', { original: { text: '/audit src', attachments: [] } })
    submitTextToSession(active, '/audit src', 'first')
    submitTextToSession(active, 'next', 'second')
    const submit = vi.mocked(active.agentInput!.submit)
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
    expect(submit.mock.calls[0]![2]).toBe('next')
    expect(fixture.dispatch).toHaveBeenCalledTimes(1)
    expect(send.mock.calls.map(([frame]) => JSON.parse(frame))).toContainEqual(
      expect.objectContaining({
        id: 'first',
        text: '/audit src',
        state: 'cancelled',
        rejected: true,
        warning: expect.stringContaining('denied'),
        restore: expect.objectContaining({ text: '/audit src' }),
      }),
    )
  })

  it('keeps the hook context private and later messages behind the decision', async () => {
    const active = session(engine)
    declare(active, engine)
    const pending = Promise.withResolvers<typeof ok>()
    fixture.dispatch.mockReturnValue(pending.promise)
    submitTextToSession(active, '/audit src', 'first')
    submitTextToSession(active, 'next', 'second')
    const submit = vi.mocked(active.agentInput!.submit)
    expect(submit).not.toHaveBeenCalled()
    pending.resolve({ ...ok, stdout: JSON.stringify({ hookSpecificOutput: { additionalContext: 'extra guidance' } }) })
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2))
    expect(submit.mock.calls.map((call) => call[2])).toEqual(['/audit src', 'next'])
    const modelInput = submit.mock.calls[0]![0]
    expect(modelInput).toContain('extra guidance')
    expect(modelInput).toContain('Audit src')
    expect(withoutContextBlocks(modelInput)).toBe('/audit src')
    expect(withoutBridgeContext(modelInput)).toBe('/audit src')
    expect(submit.mock.calls[1]![0]).not.toContain('extra guidance')
  })

  it('does not hand a checked command to a different engine', async () => {
    const active = session(engine)
    declare(active, engine)
    const send = vi.fn()
    Object.assign(active.ws, { readyState: 1, send })
    submitTextToSession(active, '/audit src', 'first')
    active.engine = 'claude'
    await vi.waitFor(() => expect(send).toHaveBeenCalled())
    expect(active.agentInput!.submit).not.toHaveBeenCalled()
    expect(JSON.parse(send.mock.calls[0]![0])).toMatchObject({ id: 'first', state: 'cancelled', rejected: true })
  })

  it('a hook for another command, a lookup of the command and plain text run nothing', async () => {
    const active = session(engine)
    declare(active, engine, 'deploy')
    submitTextToSession(active, '/audit src', 'message-1')
    declare(active, engine)
    expect(componentInvocation(active, '/audit src')?.expanded).toMatchObject({ commandName: 'audit' })
    submitTextToSession(active, 'audit the sources, please', 'message-2')
    submitTextToSession(active, '/unknown-command x', 'message-3')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(fixture.dispatch).not.toHaveBeenCalled()
  })
})

it('Claude expands its commands itself: Bridge reports no expansion', async () => {
  const active = session('claude')
  declare(active, 'claude')
  submitTextToSession(active, '/audit src', 'message-1')
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(fixture.dispatch).not.toHaveBeenCalled()
})
