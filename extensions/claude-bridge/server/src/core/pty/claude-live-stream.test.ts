import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { SynthAssistantEntry } from '../proxy/entry-synthesizer'
import { DEFAULT_STREAMING_SETTINGS } from '../proxy/streaming-settings'
import { WS_SEND_MAX_BUFFER } from './session-io'
import { socketWriteCompleted } from '../utils/socket-writes'
import { replayStreams } from './stream-delivery'
import { CodexLiveStream } from './codex-live-stream'
import { LiveAnswerFrames } from './claude-live-stream'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const answer = (text: string, over: object = {}, type = 'text') =>
  ({ message: { id: 'm', content: [{ type, text }] }, __streaming: true, ...over }) as unknown as SynthAssistantEntry

function chat(streamProtocol: number, settings = {}) {
  const frames: string[] = []
  const ws = {
    readyState: 1,
    bufferedAmount: 0,
    send: (raw: string) => {
      const { type, entry, appendText } = JSON.parse(raw)
      frames.push(`${type} ${entry?.message.content[0].text ?? appendText ?? ''}`.trim())
    },
  }
  const session = { id: 's', ws, streamProtocol } as unknown as PtySession
  const { handlers } = new LiveAnswerFrames('s', () => session, { ...DEFAULT_STREAMING_SETTINGS, ...settings })
  return { frames, handlers, session }
}
/** The proxy tells both kinds of client about every change. */
function write({ handlers }: ReturnType<typeof chat>, text: string, over?: object) {
  handlers.onEntryUpdate!(answer(text, over), false)
  handlers.onDelta!({ msgId: 'm', blockIdx: 0, appendText: text, kind: 'text' })
}

it('a current client gets the borders of a block and the text between them, never whole copies', () => {
  const page = chat(1)
  page.handlers.onSnapshot!(answer(''))
  write(page, 'a')
  write(page, 'b')
  page.handlers.onSnapshot!(answer('ab', { __streaming: false }))
  vi.runAllTimers()
  expect(page.frames).toEqual(['streaming:entry', 'streaming:delta a', 'streaming:delta b', 'streaming:entry ab'])
})

it('an old client gets the first copy at once, then the newest of each pause, and the end without waiting', () => {
  const page = chat(0)
  for (const text of ['a', 'ab', 'abc']) write(page, text)
  expect(page.frames).toEqual(['streaming:entry a'])
  vi.advanceTimersByTime(100)
  expect(page.frames).toEqual(['streaming:entry a', 'streaming:entry abc'])
  write(page, 'abcd')
  write(page, 'abcde')
  write(page, 'abcdef', { __streaming: false })
  vi.runAllTimers()
  expect(page.frames.slice(2)).toEqual(['streaming:entry abcd', 'streaming:entry abcdef'])
})

it('a client that comes back with the other protocol is served by it from the next frame', () => {
  const page = chat(0)
  write(page, 'a')
  page.session.streamProtocol = 1
  write(page, 'b')
  expect(page.frames).toEqual(['streaming:entry a', 'streaming:delta b'])
})

it.each([0, 1])('thinking and side requests stay hidden when the person chose so (protocol %i)', (protocol) => {
  const shown = (settings: object, entry: SynthAssistantEntry) => {
    const { frames, handlers } = chat(protocol, settings)
    handlers.onSnapshot!(entry)
    handlers.onEntryUpdate!(entry, false)
    return frames.length
  }
  const thinking = answer('hm', {}, 'thinking')
  expect(shown({ showThinkingStream: false }, thinking)).toBe(0)
  expect(shown({ showThinkingStream: true }, thinking)).toBe(1)
  expect(shown({ showThinkingStream: false }, answer('hm', { __streaming: false }, 'thinking'))).toBe(1)
  expect(shown({ showSideQuests: false }, answer('x', { isSidechain: true }))).toBe(0)
  expect(shown({ showSideQuests: true }, answer('x', { isSidechain: true }))).toBe(1)
})

it('starts a fresh snapshot after the client stub expires', () => {
  const page = chat(1)
  page.handlers.onSnapshot!(answer('a'))
  vi.advanceTimersByTime(21000)
  write(page, 'b')
  expect(page.frames).toEqual(['streaming:entry a', 'streaming:entry ab'])
})
it.each(['proxy', 'thread'])('replaces missed %s text and starts a new socket with the full answer', async (source) => {
  const page = chat(1)
  const thread = new CodexLiveStream(page.session)
  const writeText = (delta: string) =>
    source === 'proxy'
      ? page.handlers.onDelta!({ msgId: 'm', blockIdx: 0, kind: 'text', appendText: delta })
      : thread.delta({ kind: 'message.assistant.delta', id: 'm', threadId: 't', turnId: 'one', at: 1, delta })
  if (source === 'proxy') page.handlers.onSnapshot!(answer('a'))
  else writeText('a')
  const ws = page.session.ws as unknown as { bufferedAmount: number }
  ws.bufferedAmount = 32 * 1024 * 1024
  writeText('b')
  ws.bufferedAmount = 0
  writeText('c')
  socketWriteCompleted(page.session.ws)()
  await Promise.resolve()
  expect(page.frames).toEqual(['streaming:entry a', 'streaming:entry abc'])
  const next = chat(1)
  page.session.ws = next.session.ws
  writeText('d')
  writeText('e')
  expect(next.frames).toEqual(['streaming:entry abcd', 'streaming:delta e'])
})

it('replays on drain without waiting for a new token', async () => {
  const page = chat(1)
  const ws = page.session.ws
  page.handlers.onSnapshot!(answer('a'))
  const socket = ws as unknown as { bufferedAmount: number }
  socket.bufferedAmount = 32 * 1024 * 1024
  write(page, 'b')
  socket.bufferedAmount = 0
  socketWriteCompleted(ws)()
  await Promise.resolve()
  expect(page.frames).toEqual(['streaming:entry a', 'streaming:entry ab'])
})
it('replays throttled text even if the new protocol has not seen a delta and never rolls back', () => {
  const page = chat(0)
  write(page, 'a')
  write(page, 'abc')
  const next = chat(1)
  page.session.ws = next.session.ws
  page.session.streamProtocol = 1
  replayStreams(page.session)
  write(page, 'd')
  vi.runAllTimers()
  expect(next.frames).toEqual(['streaming:entry abc', 'streaming:delta d'])
  page.handlers.onSnapshot!(answer('abcd', { __streaming: false }))
  replayStreams(page.session)
  expect(next.frames).toHaveLength(3)
})

it.each([-1, 0, 32])('coalesces full snapshots within %i bytes of the socket limit', async (remaining) => {
  const chats = Array.from({ length: 4 }, () => chat(1))
  const streams = chats.map((page) => new CodexLiveStream(page.session))
  const token = (delta: string) => {
    for (const stream of streams)
      stream.delta({ kind: 'message.assistant.delta', id: 'm', threadId: 't', turnId: 'one', at: 1, delta })
  }
  const start = 'a'.repeat(200 * 1024)
  token(start)
  const fill = (bytes: number) => {
    for (const page of chats) (page.session.ws as unknown as { bufferedAmount: number }).bufferedAmount = bytes
  }
  fill(WS_SEND_MAX_BUFFER - remaining)
  token('b')
  const serialize = vi.spyOn(JSON, 'stringify')
  try {
    for (let i = 0; i < 100; i++) token('c')
    const snapshots = () =>
      serialize.mock.calls.filter(([frame]) => (frame as { type?: string } | undefined)?.type === 'streaming:entry')
        .length
    expect(snapshots()).toBe(0)
    fill(0)
    for (const page of chats) socketWriteCompleted(page.session.ws)()
    await Promise.resolve()
    expect(snapshots()).toBe(4)
  } finally {
    serialize.mockRestore()
  }
  for (const page of chats) expect(page.frames.at(-1) === 'streaming:entry ' + start + 'b' + 'c'.repeat(100)).toBe(true)
})
it('continues the first live answer while 32 other previews are active', () => {
  const page = chat(1)
  for (let i = 0; i < 33; i++) {
    const entry = answer('a', { message: { id: i ? 'side' + i : 'm', content: [{ type: 'text', text: 'a' }] } })
    page.handlers.onSnapshot!(entry)
  }
  write(page, 'b')
  expect(page.frames.at(-1)).toBe('streaming:delta b')
})

it('waits for room for the refused snapshot across small write completions', async () => {
  const page = chat(1)
  const ws = page.session.ws
  const socket = ws as unknown as { bufferedAmount: number }
  const start = 'д'.repeat(100 * 1024)
  page.handlers.onSnapshot!(answer(start))
  socket.bufferedAmount = WS_SEND_MAX_BUFFER
  write(page, 'b')
  const done = socketWriteCompleted(ws)
  const serialize = vi.spyOn(JSON, 'stringify')
  try {
    for (let i = 0; i < 100; i++) {
      socket.bufferedAmount -= 128
      done()
      await Promise.resolve()
    }
    const count = serialize.mock.calls.filter(([row]) => (row as { type?: string })?.type === 'streaming:entry').length
    expect(count).toBeLessThanOrEqual(1)
    expect(page.frames).toHaveLength(1)
  } finally {
    serialize.mockRestore()
  }
  write(page, 'c')
  socket.bufferedAmount = 0
  done()
  await Promise.resolve()
  expect(page.frames.at(-1) === 'streaming:entry ' + start + 'bc').toBe(true)
})

it('a smaller replacement fits before the previous blocked frame would', async () => {
  const page = chat(1)
  const ws = page.session.ws
  const socket = ws as unknown as { bufferedAmount: number }
  socket.bufferedAmount = WS_SEND_MAX_BUFFER - 512
  page.handlers.onSnapshot!(answer('a'.repeat(204800)))
  expect(page.frames).toHaveLength(0)
  page.handlers.onSnapshot!(answer('short'))
  socket.bufferedAmount -= 128
  socketWriteCompleted(ws)()
  await Promise.resolve()
  expect(page.frames).toEqual(['streaming:entry short'])
})
