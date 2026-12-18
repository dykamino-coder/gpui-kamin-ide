import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { WebSocket as WS } from 'ws'
import { FORM_REQUEST } from '@kamin/bridge-elicitation/fixtures'
import type { PtySession } from '../types/pty'
import type { McpElicitationAnswer } from '../types/elicitation'

vi.mock('../logging', () => ({ warnLog: vi.fn(), debugLog: vi.fn(), errorLog: vi.fn(), infoLog: vi.fn() }))
vi.mock('./mcp-elicitation', () => ({ elicitInChat: vi.fn() }))

import { dropClientElicitations, handleClientWsMessage } from './client-elicitation'

const engines = ['claude', 'codex', 'antigravity'] as const
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function socket() {
  const events = new EventEmitter().setMaxListeners(0)
  const frames: unknown[] = []
  const ws = Object.assign(events, {
    readyState: 1,
    bufferedAmount: 0,
    send: (frame: string) => frames.push(JSON.parse(frame)),
  }) as unknown as WS
  const unrelatedClose = vi.fn()
  events.on('close', unrelatedClose)
  return { ws, events, frames, baseline: events.listenerCount('close'), unrelatedClose }
}

describe.each(engines)('%s client question ownership', (engine) => {
  it('releases completed legacy questions while the socket stays open', async () => {
    const { ws, events, frames, baseline, unrelatedClose } = socket()
    const session = { id: `completed-${engine}`, engine, ws } as PtySession
    const signals: AbortSignal[] = []
    const retained: number[] = []
    for (let cycle = 0; cycle < 20; cycle++) {
      const ask = vi.fn((_session: PtySession, _request: unknown, signal: AbortSignal) => {
        signals.push(signal)
        if (cycle % 4 === 3) return Promise.reject(new Error('question failed'))
        const actions = ['accept', 'decline', 'cancel'] as const
        return Promise.resolve<McpElicitationAnswer>({ action: actions[cycle % 4]! })
      })
      handleClientWsMessage(ws, { ...FORM_REQUEST, id: `question-${cycle}` }, session, ask)
      await tick()
      retained.push(events.listenerCount('close') - baseline)
    }
    expect(frames).toHaveLength(20)
    expect(retained).toEqual(Array(20).fill(0))
    events.emit('close')
    expect(unrelatedClose).toHaveBeenCalledOnce()
    expect(signals.every((signal) => !signal.aborted)).toBe(true)
    dropClientElicitations(session.id)
  })

  it('releases pending socket listeners at sleep/teardown even before the question settles', async () => {
    const { ws, events, frames, baseline } = socket()
    const session = { id: `dropped-${engine}`, engine, ws } as PtySession
    const retained: number[] = []
    const pendingListeners: number[] = []
    for (let cycle = 0; cycle < 20; cycle++) {
      let resolve!: (answer: McpElicitationAnswer) => void
      let signal!: AbortSignal
      const pending = new Promise<McpElicitationAnswer>((done) => (resolve = done))
      const ask = vi.fn((_session: PtySession, _request: unknown, given: AbortSignal) => {
        signal = given
        return pending
      })
      handleClientWsMessage(ws, { ...FORM_REQUEST, id: `question-${cycle}` }, session, ask)
      pendingListeners.push(events.listenerCount('close') - baseline)
      dropClientElicitations(session.id)
      expect(signal.aborted).toBe(true)
      retained.push(events.listenerCount('close') - baseline)
      resolve({ action: 'accept' })
      await tick()
      expect(frames).toHaveLength(0)
    }
    expect(retained).toEqual(Array(20).fill(0))
    expect(pendingListeners).toEqual(Array(20).fill(1))
  })
})
