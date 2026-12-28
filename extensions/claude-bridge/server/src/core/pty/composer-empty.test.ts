// A draft typed into the console and taken away again (INC-2026-0298): the CLI says
// that its composer is empty, however the text left it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fixture } from './cli-mod-module.test-support'
import { ComposerView, setComposerQuestion } from './composer-view'
import type { PtySession } from '../types/pty'

type Fixture = Awaited<ReturnType<typeof fixture>>
const polls = async (f: Fixture, count = 3) => {
  for (let i = 0; i < count; i++) {
    void f.tick() // an idle one is held open
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

it('says once that the composer is empty, and not while text or a dialog holds it', async () => {
  const f = await fixture()
  const empty = vi.fn()
  f.compose('my own words')
  f.transport.whenEmpty(empty)
  await polls(f)
  expect(empty).not.toHaveBeenCalled()
  f.dialog(true)
  f.compose('')
  await polls(f)
  expect(empty).not.toHaveBeenCalled()
  f.dialog(false)
  await polls(f)
  expect(empty).toHaveBeenCalledOnce()
  await polls(f)
  expect(empty).toHaveBeenCalledOnce()
})

it('keeps the question over a lost answer and a gap in the lease', async () => {
  const f = await fixture()
  const empty = vi.fn()
  f.compose('x')
  f.loseCommands()
  f.transport.whenEmpty(empty)
  await polls(f, 1)
  f.expire()
  await polls(f)
  f.compose('')
  await polls(f)
  expect(empty).toHaveBeenCalledOnce()
})

it('leaves an idle poll held while the text stays', async () => {
  const f = await fixture()
  f.compose('x')
  f.transport.whenEmpty(vi.fn())
  await polls(f, 9)
  await vi.waitFor(() => expect((f.transport as unknown as { held?: unknown }).held).toBeDefined())
})

function composer() {
  const asked: Array<() => void> = []
  const draftGone = vi.fn()
  const session = { pty: {} } as unknown as PtySession
  setComposerQuestion(session, (then) => void asked.push(then))
  const host = { writing: vi.fn(() => false), draftGone }
  return { view: new ComposerView(session, host), asked, draftGone, host }
}
describe('the draft the keys left', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it.each(['\x7f', '\x17', '\x1b[3~', '\x1b[B', '\x1f'])('drops the draft on the word of the CLI after %j', (key) => {
    const f = composer()
    f.view.typed('abc')
    f.view.typed(key)
    expect(f.view.draft).toBe(true)
    vi.advanceTimersByTime(200)
    expect(f.asked).toHaveLength(1)
    f.asked[0]!()
    expect(f.view.draft).toBe(false)
    expect(f.draftGone).toHaveBeenCalledOnce()
  })

  it('asks after the echo of a key, and takes no answer from before it', () => {
    const f = composer()
    f.view.typed('a')
    vi.advanceTimersByTime(100)
    expect(f.asked).toHaveLength(0)
    vi.advanceTimersByTime(100)
    f.view.typed('b')
    f.asked[0]!()
    expect(f.view.draft).toBe(true)
    vi.advanceTimersByTime(200)
    expect(f.asked).toHaveLength(2)
  })

  it('asks again when Bridge was writing at the answer', () => {
    const f = composer()
    f.view.typed('a')
    vi.advanceTimersByTime(200)
    f.host.writing.mockReturnValueOnce(true)
    f.asked[0]!()
    expect(f.view.draft).toBe(true)
    vi.advanceTimersByTime(200)
    f.asked[1]!()
    expect(f.view.draft).toBe(false)
  })

  it('asks nothing when the keys left no text', () => {
    const f = composer()
    f.view.typed('\r')
    f.view.typed('\x15')
    vi.advanceTimersByTime(500)
    expect(f.asked).toHaveLength(0)
  })
})
