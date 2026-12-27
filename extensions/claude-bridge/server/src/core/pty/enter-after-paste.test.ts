// Enter follows the pasted text into Claude's composer only when it stands there with its
// pictures (INC-2026-0338): the real module, the server's side of it and the terminal's writes.
import { afterEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { fixture } from './cli-mod-module.test-support'
import { NOT_SHOWN } from './session-paste'
import { clearSessionInputState, setSessionPromptReady } from './session-input-coordinator'

const sessions: PtySession[] = []
afterEach(() => {
  sessions.splice(0).forEach(clearSessionInputState)
  vi.useRealTimers()
})

async function console_(text: string) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const writes: string[] = []
  const listeners = new Set<(data: string) => void>()
  const pty = {
    write: (data: string) => void writes.push(data),
    onData: (listener: (data: string) => void) => {
      listeners.add(listener)
      return { dispose: () => listeners.delete(listener) }
    },
  }
  const f = await fixture(true, { engine: 'claude', pty } as unknown as Partial<PtySession>)
  const { session } = f.control as unknown as { session: PtySession }
  sessions.push(session)
  setSessionPromptReady(session, true)
  /** Polls between steps of the clock; the CLI's spinner paints all the while. */
  const pass = async (ms: number) => {
    for (let at = 0; at < ms; at += 50) {
      if (at % 200 === 0) listeners.forEach((listener) => listener('*'))
      void f.tick() // an idle poll is held open
      f.pass(50)
      await vi.advanceTimersByTimeAsync(50)
    }
  }
  f.control!.submit(text, 'one')
  await pass(400)
  expect(writes.filter((data) => data.startsWith('\x1b[200~')).length).toBe(1)
  return {
    ...f,
    pass,
    pastes: () => writes.filter((data) => data.startsWith('\x1b[200~')).length,
    keys: () => writes.filter((data) => data === '\r').length,
    shows: (shown: string, kind = 'engine') =>
      f.run('prompt.change', { text: shown, cursor: shown.length, origin: { kind } }),
    last: () => f.frames.filter((frame) => frame.id === 'one').at(-1) as { state?: string; warning?: string },
  }
}

it('presses no Enter while the CLI still reads the pictures of the message', async () => {
  const f = await console_('look\n/work/a.png\n/work/b.png')
  await f.pass(3000)
  expect(f.keys()).toBe(0)
  await f.shows('[Image #1] [Image #2] look')
  await f.pass(200)
  expect(f.keys()).toBe(1)
  await f.pass(1000)
  expect(f.keys()).toBe(1)
})

it.each([
  ['one of two pictures', '[Image #1] look'],
  ['another text', 'look around'],
])('does not take %s for the message', async (_name, shown) => {
  const f = await console_('look\n/work/a.png\n/work/b.png')
  await f.shows(shown)
  await f.pass(500)
  expect(f.keys()).toBe(0)
})

it('gives the message back when the CLI never shows it', async () => {
  const f = await console_('look\n/work/a.png')
  await f.pass(11_000)
  expect(f.keys()).toBe(0)
  expect(f.last()).toMatchObject({ state: 'cancelled', rejected: true, warning: NOT_SHOWN })
  // The CLI wakes up: its text is in the composer, and nothing sends it.
  await f.shows('[Image #1] look')
  await f.pass(500)
  expect(f.keys()).toBe(0)
})

it('types the message once more after a dialog came before its Enter', async () => {
  const f = await console_('look\n/work/a.png')
  f.dialog(true)
  await f.shows('[Image #1] look')
  await f.pass(4000)
  expect(f.keys()).toBe(0)
  expect(f.last().state).not.toBe('cancelled')
  f.dialog(false)
  await f.pass(1000)
  // The first one left the composer, or the message would hold both.
  expect((await f.composer()).text).toBe('')
  expect(f.pastes()).toBe(2)
  await f.shows('[Image #2] look')
  await f.pass(300)
  expect(f.keys()).toBe(1)
})
