// The relay of an MCP question from a server the Bridge client runs: the
// shared wire examples are read here as the client writes them, the question
// takes the chat's elicitation path with the client as its source, and every
// request gets exactly one answer, also when it ends without one.
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WebSocket as WS } from 'ws'
import type { PtySession } from '../types/pty'
import type { McpElicitationAnswer } from '../types/elicitation'
import { ACCEPT, CANCEL, FORM_REQUEST, MALFORMED_REQUESTS, URL_REQUEST } from '@kamin/bridge-elicitation/fixtures'
import {
  advertisesClientElicitation,
  parseClientElicitationAnswer,
  parseClientElicitationRequest,
} from '@kamin/bridge-elicitation'

vi.mock('../logging', () => ({ warnLog: vi.fn(), debugLog: vi.fn(), errorLog: vi.fn(), infoLog: vi.fn() }))
vi.mock('./mcp-elicitation', () => ({ elicitInChat: vi.fn() }))

import {
  dropClientElicitations,
  handleClientWsMessage,
  resendClientElicitationAnswers,
  SESSION_PROTOCOLS,
} from './client-elicitation'
import { warnLog } from '../logging'

function socket() {
  const events = new EventEmitter()
  const frames: Record<string, unknown>[] = []
  const ws = {
    readyState: 1,
    bufferedAmount: 0,
    send: (frame: string) => frames.push(JSON.parse(frame)),
    once: (name: string, listener: () => void) => events.once(name, listener),
    off: (name: string, listener: () => void) => events.off(name, listener),
  } as unknown as WS
  return { ws, frames, close: () => events.emit('close') }
}

const sessionOn = (ws: WS) => ({ id: 'session', ws }) as unknown as PtySession

function deferred() {
  let resolve!: (answer: McpElicitationAnswer) => void
  const promise = new Promise<McpElicitationAnswer>((done) => (resolve = done))
  return { promise, resolve }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
/** A question from a client that keeps waiting across a reconnect. */
const KEPT = { ...FORM_REQUEST, reconnect: true }

afterEach(() => vi.clearAllMocks())

describe('wire contract', () => {
  it('reads the shared examples and refuses every malformed one with the id it can still answer', () => {
    expect(parseClientElicitationRequest(FORM_REQUEST)).toEqual(FORM_REQUEST)
    expect(parseClientElicitationRequest(URL_REQUEST)).toEqual(URL_REQUEST)
    expect(parseClientElicitationAnswer(ACCEPT)).toEqual(ACCEPT)
    for (const { value, id } of MALFORMED_REQUESTS) {
      const refused = parseClientElicitationRequest(value)
      expect(refused).toMatchObject({ error: expect.any(String) })
      expect((refused as { id?: string }).id).toBe(id)
    }
  })

  it('advertises the version in every session:created and keeps the session-end protocol', () => {
    expect(SESSION_PROTOCOLS).toMatchObject({ sessionEndProtocol: 1 })
    expect(advertisesClientElicitation({ type: 'session:created', ...SESSION_PROTOCOLS })).toBe(true)
    // An older server's session:created: the client keeps its own dialog.
    expect(advertisesClientElicitation({ type: 'session:created', sessionEndProtocol: 1 })).toBe(false)
  })
})

describe('relayed question', () => {
  it("takes the chat's elicitation path with the client as its source and answers once", async () => {
    const { ws, frames } = socket()
    const ask = vi.fn(() => Promise.resolve<McpElicitationAnswer>({ action: 'accept', content: { city: 'Oslo' } }))
    handleClientWsMessage(ws, FORM_REQUEST, sessionOn(ws), ask)
    handleClientWsMessage(ws, FORM_REQUEST, sessionOn(ws), ask)
    await tick()
    expect(ask).toHaveBeenCalledTimes(1)
    const [, request, , source] = ask.mock.calls[0] as unknown as unknown[]
    expect(request).toEqual({
      serverName: 'weather',
      from: 'weather',
      message: 'Which city?',
      mode: 'form',
      requestedSchema: FORM_REQUEST.requestedSchema,
      elicitationId: 'ask-1',
    })
    expect(source).toBe('client')
    expect(frames).toEqual([ACCEPT])
  })

  it('carries a URL question with its address and no values', async () => {
    const { ws, frames } = socket()
    const ask = vi.fn((..._args: unknown[]) => Promise.resolve<McpElicitationAnswer>({ action: 'accept' }))
    handleClientWsMessage(ws, URL_REQUEST, sessionOn(ws), ask)
    await tick()
    expect(ask.mock.calls[0]?.[1]).toMatchObject({ mode: 'url', url: URL_REQUEST.url })
    expect(frames).toEqual([{ type: 'client-elicitation:answer', v: 1, id: URL_REQUEST.id, action: 'accept' }])
  })

  it('a cancel from the client withdraws the question and answers cancel once', async () => {
    const { ws, frames } = socket()
    const pending = deferred()
    let signal: AbortSignal | undefined
    const ask = vi.fn((_s: PtySession, _r: unknown, given: AbortSignal) => {
      signal = given
      given.addEventListener('abort', () => pending.resolve({ action: 'cancel' }))
      return pending.promise
    })
    handleClientWsMessage(ws, FORM_REQUEST, sessionOn(ws), ask)
    handleClientWsMessage(ws, CANCEL, sessionOn(ws), ask)
    handleClientWsMessage(ws, CANCEL, sessionOn(ws), ask)
    await tick()
    expect(signal?.aborted).toBe(true)
    expect(frames).toEqual([{ type: 'client-elicitation:answer', v: 1, id: FORM_REQUEST.id, action: 'cancel' }])
  })

  it("an older client's question is withdrawn with its socket; a late answer is not sent as accept", async () => {
    const { ws, frames, close } = socket()
    const pending = deferred()
    let signal: AbortSignal | undefined
    const ask = vi.fn((_s: PtySession, _r: unknown, given: AbortSignal) => ((signal = given), pending.promise))
    handleClientWsMessage(ws, FORM_REQUEST, sessionOn(ws), ask)
    close()
    expect(signal?.aborted).toBe(true)
    pending.resolve({ action: 'accept', content: { city: 'late' } })
    await tick()
    expect(frames).toEqual([{ type: 'client-elicitation:answer', v: 1, id: FORM_REQUEST.id, action: 'cancel' }])
  })

  it('a closed socket keeps the question for a reconnect of the same session, which gets the answer', async () => {
    const first = socket()
    const session = sessionOn(first.ws)
    const pending = deferred()
    let signal: AbortSignal | undefined
    const ask = vi.fn((_s: PtySession, _r: unknown, given: AbortSignal) => ((signal = given), pending.promise))
    handleClientWsMessage(first.ws, KEPT, session, ask)
    ;(first.ws as { readyState: number }).readyState = 3
    first.close()
    expect(signal?.aborted).toBe(false)
    pending.resolve({ action: 'accept', content: { city: 'Oslo' } })
    await tick()
    expect(first.frames).toEqual([])
    const second = socket()
    session.ws = second.ws
    resendClientElicitationAnswers(session)
    resendClientElicitationAnswers(session)
    expect(second.frames).toEqual([ACCEPT])
  })

  it('a cancel from the reconnected client and the end of the session withdraw the question', async () => {
    const first = socket()
    const session = sessionOn(first.ws)
    const signals: AbortSignal[] = []
    const ask = vi.fn((_s: PtySession, _r: unknown, given: AbortSignal) => {
      signals.push(given)
      return new Promise<McpElicitationAnswer>((resolve) =>
        given.addEventListener('abort', () => resolve({ action: 'cancel' })),
      )
    })
    handleClientWsMessage(first.ws, KEPT, session, ask)
    handleClientWsMessage(first.ws, { ...KEPT, id: 'second' }, session, ask)
    first.close()
    const second = socket()
    session.ws = second.ws
    handleClientWsMessage(second.ws, CANCEL, session, ask)
    expect(signals[0]?.aborted).toBe(true)
    await tick()
    expect(second.frames).toEqual([{ type: 'client-elicitation:answer', v: 1, id: FORM_REQUEST.id, action: 'cancel' }])
    dropClientElicitations(session.id)
    expect(signals[1]?.aborted).toBe(true)
    await tick()
    expect(second.frames).toHaveLength(1)
  })

  it('without a live session on this socket the question is answered cancel and asks nothing', async () => {
    const { ws, frames } = socket()
    const ask = vi.fn()
    handleClientWsMessage(ws, FORM_REQUEST, undefined, ask)
    handleClientWsMessage(ws, { ...FORM_REQUEST, id: 'other' }, sessionOn(socket().ws), ask)
    await tick()
    expect(ask).not.toHaveBeenCalled()
    expect(frames.map((frame) => [frame.id, frame.action])).toEqual([
      [FORM_REQUEST.id, 'cancel'],
      ['other', 'cancel'],
    ])
  })

  it('a malformed request with an id is answered cancel; one without an id and unknown types are only logged', async () => {
    const { ws, frames } = socket()
    const ask = vi.fn()
    for (const { value } of MALFORMED_REQUESTS) handleClientWsMessage(ws, (value ?? {}) as object, sessionOn(ws), ask)
    handleClientWsMessage(ws, { type: 'something:new' }, sessionOn(ws), ask)
    await tick()
    expect(ask).not.toHaveBeenCalled()
    const answerable = MALFORMED_REQUESTS.filter((entry) => entry.id).length
    expect(frames).toHaveLength(answerable)
    expect(frames.every((frame) => frame.action === 'cancel')).toBe(true)
    expect(vi.mocked(warnLog)).toHaveBeenCalledWith('Unknown WS message type', { type: 'something:new' })
  })
})
