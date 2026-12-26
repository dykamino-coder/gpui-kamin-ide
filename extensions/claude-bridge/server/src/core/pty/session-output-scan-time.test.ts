// The console reader runs on the server's main thread for every chunk of every
// chat. Its patterns must take time in proportion to the chunk: one long word
// next to the API's address used to stop all chats for seconds.
import { expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { attachOutputDebounce } from './session-io'

/** The largest piece a terminal hands over at once. */
const CHUNK = 64 * 1024
const ADDRESS = ' https://api.anthropic.com/v1/messages '

function openConsole() {
  let read: (data: string) => void = () => {}
  const session = {
    id: 'scan',
    state: 'running',
    ws: { readyState: 1, bufferedAmount: 0, send: vi.fn() },
    outputBuffer: [],
    outputBufferBytes: 0,
    lastActivityAt: new Date(),
    pty: { onData: (cb: typeof read) => ((read = cb), { dispose: vi.fn() }), pause: vi.fn(), resume: vi.fn() },
  } as unknown as PtySession
  attachOutputDebounce(session)
  return { session, read: (data: string) => read(data) }
}

it.each([
  ['one long word', 'z'.repeat(CHUNK) + ADDRESS],
  ['base64', 'aGVsbG8'.repeat(CHUNK / 7) + ADDRESS],
  ['a ruler of dashes', '-'.repeat(CHUNK) + ADDRESS],
  ['spinner glyphs', '\x1b[m' + '⠋'.repeat(CHUNK)],
])('reads a chunk with %s without stopping the server', (_name, chunk) => {
  const { read, session } = openConsole()
  const start = performance.now()
  read(chunk)
  const took = performance.now() - start
  session.outputDebounce!.dispose()
  // About 1 to 15 ms; seconds before for the first three. The margin is for a busy machine.
  expect(took).toBeLessThan(500)
})

it('still reads the status line behind other spinner glyphs', () => {
  const { read, session } = openConsole()
  read('\x1b[m✳ Thinking… \x1b[2m(58s · ↓ 219 tokens)\x1b[m' + ' ⠋'.repeat(50))
  expect(session.lastStatusText).toBe('Thinking… (58s · ↓ 219 tokens)')
  session.outputDebounce!.dispose()
})
