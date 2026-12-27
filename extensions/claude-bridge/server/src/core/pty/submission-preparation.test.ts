import 'reflect-metadata'
import { expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { returnSessionQueue } from './cli-control-registry'
import { submitTextToSession } from './session-io'
import { holdSessionPublication } from './session-publication'
import { inputBudget } from './session-input-budget'
import { deliveryGates } from './submission-expansion'
import { prepareMessageFile } from './message-file'

vi.mock('./message-file', async (original) => ({
  ...(await original<typeof import('./message-file')>()),
  prepareMessageFile: vi.fn(),
}))

it.each(['claude', 'codex', 'antigravity'] as const)(
  '%s Escape returns the preparing and waiting drafts and invalidates their continuations',
  async (engine) => {
    const write = Promise.withResolvers<string>()
    vi.mocked(prepareMessageFile).mockReturnValueOnce(write.promise)
    const submit = vi.fn()
    const frames: unknown[] = []
    const session = {
      engine,
      id: 'live',
      state: 'running',
      settingsDir: '/test',
      agentInput: { submit },
      ws: { readyState: 1, bufferedAmount: 0, send: (raw: string) => frames.push(JSON.parse(raw)) },
    } as unknown as PtySession
    const original = { text: 'message', attachments: [{ path: '/a.png', name: 'a.png', ext: 'png' }] }
    submitTextToSession(session, 'x'.repeat(20481), 'first', { original })
    submitTextToSession(session, 'later', 'second')
    expect(submit).not.toHaveBeenCalled()
    expect(returnSessionQueue(session, false)).toEqual(['first', 'second'])
    expect(returnSessionQueue(session, false)).toEqual([])
    expect(inputBudget(session).holdsMessage()).toBe(false)
    expect(frames).toContainEqual(expect.objectContaining({ id: 'first', rejected: true, restore: original }))
    expect(frames).toContainEqual(expect.objectContaining({ id: 'second', rejected: true, text: 'later' }))
    submitTextToSession(session, 'fresh', 'third')
    expect(submit).toHaveBeenCalledTimes(1)
    write.resolve('old continuation')
    await new Promise((done) => setImmediate(done))
    expect(submit).toHaveBeenCalledTimes(1)
    expect(submit.mock.calls[0]?.[0]).toBe('fresh')
  },
)

it('Escape while a permission change is pending preserves the gate for later messages', async () => {
  const submit = vi.fn()
  const session = { id: 's', state: 'running', agentInput: { submit }, ws: { readyState: 3 } } as unknown as PtySession
  const pending = Promise.withResolvers<void>()
  deliveryGates.set(session, pending.promise)
  submitTextToSession(session, 'first', 'a')
  submitTextToSession(session, 'duplicate', 'a')
  submitTextToSession(session, 'second', 'b')
  expect(returnSessionQueue(session, false)).toEqual(['a', 'b'])
  submitTextToSession(session, 'new', 'c')
  expect(submit).not.toHaveBeenCalled()
  deliveryGates.delete(session)
  pending.resolve()
  await new Promise((done) => setImmediate(done))
  expect(submit.mock.calls.map((row) => row[0])).toEqual(['new'])
})

it('keeps the returned draft when preparation fails during the publication hold of a successful switch', async () => {
  const gate = Promise.withResolvers<void>()
  const frames: { id?: string; rejected?: boolean }[] = []
  const session = {
    id: 'leaving',
    state: 'running',
    agentInput: { submit: vi.fn() },
    ws: { readyState: 1, bufferedAmount: 0, send: (raw: string) => frames.push(JSON.parse(raw)) },
  } as unknown as PtySession
  deliveryGates.set(session, gate.promise)
  const original = { text: 'first', attachments: [{ name: 'a.png', path: '/a.png', ext: 'png' }] }
  submitTextToSession(session, 'first', 'a', { original })
  const held = holdSessionPublication(session.id)
  try {
    gate.reject(new Error('workspace disconnected'))
    await new Promise((done) => setImmediate(done))
  } finally {
    held.finish(true)
  }
  expect(frames.filter((row) => row.rejected)).toMatchObject([{ id: 'a', restore: original }])
})
