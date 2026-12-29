// Escape between Enter and the turn, over the real module and the server's side of it
// (INC-2026-0287). The CLI's answers are those of Claude Code 2.1.354.
import { expect, it, vi } from 'vitest'
import { fixture } from './cli-mod-module.test-support'
import { STOPPED_BEFORE_RUN } from '../../cli-mod/hooks/protocol.js'
import { takenRows as byModule } from '../../cli-mod/hooks/own-text.js'
import { STOPPED_BEFORE_RUN as SHOWN } from '@kamin/bridge-submissions'
import { takenRows as byReceipt } from '../../../../packages/submission-contract/prompt-text'

const CHECKED = 'the turn was interrupted while the prompt was checked'
const REMOVED = 'the prompt was removed from the queue before it ran'
const NO_INPUT = 'the session was stopped and nobody has sent input since'

type Fixture = Awaited<ReturnType<typeof fixture>>
const states = (f: Fixture, id: string) =>
  f.frames.filter((frame) => frame.type === 'session:submission' && frame.id === id) as unknown as Array<{
    state: string
    rejected?: boolean
  }>
const settle = async (f: Fixture, polls = 4) => {
  for (let i = 0; i < polls; i++) await f.tick()
}
const queued = () => new Promise((resolve) => setTimeout(resolve, 60))

/** A message typed into the terminal, as one with a file is, up to its Enter. */
async function typed(id = 'one') {
  const f = await fixture(true)
  f.transport.terminalDelivery = { needs: () => true, send: (_text, done) => done(true) }
  f.control!.submit('look at\n/work/a.txt', id)
  await queued()
  await settle(f)
  return f
}
const enter = (f: Fixture, next: () => unknown = () => ({})) =>
  f.run('prompt.submit', { text: 'look at\n/work/a.txt', origin: { kind: 'composer' } }, next)

/** The person's own text stands in the composer: the plugin submits a plain message past it. */
const draft = (f: Fixture) => f.run('prompt.change', { text: 'mine', origin: { kind: 'keys' } })

it.each([CHECKED, REMOVED])('returns a prompt the CLI says it did not take: %s', async (drop) => {
  const f = await fixture(true)
  await draft(f)
  let answer!: (result: object) => void
  f.submit.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
  f.control!.submit('hello', 'one')
  await queued()
  await settle(f)
  expect(f.submit).toHaveBeenCalledOnce()
  // Its place is the terminal's key: the CLI answers for the prompt itself.
  expect(f.control!.interrupt()).toBe(false)
  answer({ drop })
  await settle(f)
  expect(states(f, 'one').at(-1)).toMatchObject({ state: 'cancelled', rejected: true })
})

it('does not type a stopped prompt that the CLI then refuses, and types one nobody stopped', async () => {
  for (const stop of [true, false]) {
    const f = await fixture(true)
    const send = vi.fn((_text: string, done: (sent: boolean) => void) => done(true))
    f.transport.terminalDelivery = { needs: () => false, send }
    await draft(f)
    let answer!: (result: object) => void
    f.submit.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    f.control!.submit('hello', 'one')
    await queued()
    await settle(f)
    if (stop) f.control!.interrupt()
    f.run('prompt.change', { text: '', origin: { kind: 'keys' } })
    answer({ drop: NO_INPUT })
    await settle(f, 6)
    expect(send).toHaveBeenCalledTimes(stop ? 0 : 1)
    expect(states(f, 'one').at(-1)?.state).toBe(stop ? 'cancelled' : 'sending')
  }
})

it('types a message given to a turn that was stopped meanwhile, unless the person stopped it too', async () => {
  for (const stop of [true, false]) {
    const f = await fixture(true)
    const send = vi.fn((_text: string, done: (sent: boolean) => void) => done(true))
    f.transport.terminalDelivery = { needs: () => false, send }
    let answer!: (result: object) => void
    f.submit.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    const [accepted, dropped] = [vi.fn(), vi.fn()]
    await f.turn('one', 'first')
    f.transport.steer('next', accepted, dropped, 'two')
    await settle(f)
    await f.run('turn.complete', { turnId: 'one', isAborted: true })
    if (stop) f.transport.stop('two', dropped, () => {})
    answer({ drop: NO_INPUT })
    await settle(f, 6)
    expect(send.mock.calls.map(([text]) => text)).toEqual(stop ? [] : ['next'])
    expect([accepted.mock.calls.length, dropped.mock.calls.length > 0]).toEqual(stop ? [0, true] : [1, false])
  }
})

it('drops a typed message that still stands in the composer, once the CLI takes it', async () => {
  const f = await typed()
  expect(f.control!.delivering()).toBe(true)
  expect(f.control!.interrupt()).toBe(true)
  // A second press asks again: both get the one answer.
  expect(f.control!.interrupt()).toBe(true)
  await settle(f)
  expect(states(f, 'one').at(-1)?.state).toBe('sending')
  const next = vi.fn()
  expect(await enter(f, next)).toEqual({ drop: STOPPED_BEFORE_RUN })
  expect(next).not.toHaveBeenCalled()
  await settle(f)
  expect(states(f, 'one').at(-1)).toMatchObject({ state: 'cancelled', rejected: true })
  expect((f.transport as unknown as { pending: Map<number, unknown> }).pending.size).toBe(0)
})

it('drops a typed message while its hooks run', async () => {
  const f = await typed()
  const answer = enter(f, () => new Promise(() => {}))
  await settle(f)
  expect(f.control!.interrupt()).toBe(true)
  await settle(f)
  expect(await answer).toEqual({ drop: STOPPED_BEFORE_RUN })
  expect(states(f, 'one').at(-1)).toMatchObject({ state: 'cancelled', rejected: true })
})

it('ends the turn of a message that was past its hooks, and only that turn', async () => {
  const f = await typed()
  await enter(f)
  const abort = vi.spyOn(f.transport, 'abort').mockReturnValue(true)
  expect(f.control!.interrupt()).toBe(true)
  await settle(f)
  expect(abort).not.toHaveBeenCalled()
  await f.turn('turn-one', 'look at\n/work/a.txt')
  await settle(f)
  expect(abort.mock.calls.map(([turn]) => turn)).toEqual(['turn-one'])
  await f.run('turn.complete', { turnId: 'turn-one', isAborted: true })
  await settle(f)
  await f.turn('turn-two', 'something else')
  await settle(f)
  expect(abort).toHaveBeenCalledOnce()
  expect(states(f, 'one').some(({ rejected }) => rejected)).toBe(false)
})

it('returns a message with its file that Escape in the console put back, and sends the next one', async () => {
  const f = await typed()
  const send = vi.spyOn(f.transport.terminalDelivery!, 'send')
  await expect(enter(f, () => Promise.reject(new Error('user-cancel')))).rejects.toThrow('user-cancel')
  await f.run('prompt.change', { text: 'look at\n/work/a.txt', cursor: 0, origin: { kind: 'engine' } })
  await settle(f)
  expect(states(f, 'one').at(-1)).toMatchObject({ state: 'cancelled', rejected: true })
  f.control!.submit('next', 'two')
  await queued()
  await settle(f)
  expect(send.mock.calls.map(([text]) => text)).toEqual(['next'])
})

it.each(['', '\n/work/a.txt'])(
  'returns only the words of the person, and the next message carries the note of the switch again%s',
  async (file) => {
    const NOTE =
      '\n\n<bridge-context>\n[Bridge system note: Model switched]\n' +
      '<pasted_content id="0a1b">\nan older paste\n</pasted_content id="0a1b">\n</bridge-context>'
    const f = await fixture(true)
    const send = vi.fn((_text: string, done: (sent: boolean) => void) => done(true))
    f.transport.terminalDelivery = { needs: () => true, send }
    let carrier: string | undefined
    const submit = (id: string, words: string) =>
      f.control!.submit(words, id, words, () => {
        carrier ??= id
        return {
          text: carrier === id ? words + NOTE : words,
          accepted: () => {},
          released: () => (carrier = carrier === id ? undefined : carrier),
        }
      })
    submit('one', `first${file}`)
    await queued()
    await settle(f)
    // The CLI wraps so long a paste; Escape in the console ends its hooks and puts it back.
    const typed = send.mock.calls[0]![0]
    const shown = `[Pasted text #1 +${typed.split('\n').length - 1} lines]`
    const origin = { kind: 'engine' }
    await f.run('prompt.change', { text: shown, cursor: 0, origin })
    const within = typed.replace(/<(\/?pasted_content)/g, '<\\$1')
    const text = `\n\n<pasted_content id="ad6f">\n${within}\n</pasted_content id="ad6f">\n`
    const hooks = f.run('prompt.submit', { text, origin: { kind: 'composer' } }, () => Promise.reject(new Error('cut')))
    await expect(hooks).rejects.toThrow('cut')
    await f.run('prompt.change', { text: shown, cursor: 0, origin })
    await settle(f)
    expect(states(f, 'one').at(-1)).toMatchObject({ state: 'cancelled', rejected: true, text: `first${file}` })
    submit('two', 'second')
    await queued()
    await settle(f)
    expect(send.mock.calls.map(([sent]) => sent)).toEqual([`first${file}${NOTE}`, `second${NOTE}`])
  },
)

it('leaves alone what the person sends from the console while a stopped message waits', async () => {
  const f = await typed()
  const abort = vi.spyOn(f.transport, 'abort').mockReturnValue(true)
  f.control!.interrupt()
  await settle(f)
  for (const text of ['??', 'look at', 'an unrelated question']) {
    const next = vi.fn(() => ({ text }))
    expect(await f.run('prompt.submit', { text, origin: { kind: 'composer' } }, next)).toEqual({ text })
    expect(next).toHaveBeenCalledOnce()
    await f.turn(`console ${text}`, text)
    await settle(f)
    await f.run('turn.complete', { turnId: `console ${text}` })
  }
  expect(abort).not.toHaveBeenCalled()
  expect(states(f, 'one').at(-1)?.state).toBe('sending')
})

const TWO = 'inspect\n/work/a.png\n/work/b.png'
const TWICE = 'inspect\n/work/a.png\n/work/a.png'
it('neither drops nor confirms a message by a prompt with one of its pictures twice', async () => {
  const f = await fixture(true)
  f.transport.terminalDelivery = { needs: () => true, send: (_text, done) => done(true) }
  f.control!.submit(TWO, 'one')
  await queued()
  await settle(f)
  expect(f.control!.interrupt()).toBe(true)
  await settle(f)
  const next = vi.fn(() => ({ text: TWICE }))
  const run = f.run('prompt.submit', { text: TWICE, origin: { kind: 'composer' } }, next)
  expect(await run).toEqual({ text: TWICE })
  expect(next).toHaveBeenCalledOnce()
  const timestamp = new Date().toISOString()
  const row = { type: 'user', uuid: 'other', timestamp, message: { role: 'user', content: TWICE } }
  f.control!.transcript([row] as never)
  expect(states(f, 'one').at(-1)).not.toMatchObject({ state: 'read' })
})

it('does not end the turn that begins in the same poll as the answer to a stop', async () => {
  const f = await typed()
  const abort = vi.spyOn(f.transport, 'abort').mockReturnValue(true)
  f.control!.interrupt()
  await settle(f)
  expect(await enter(f)).toHaveProperty('drop')
  await f.run('prompt.submit', { text: 'question B', origin: { kind: 'composer' } }, () => ({ text: 'question B' }))
  await f.turn('B', 'question B')
  await settle(f)
  expect(states(f, 'one').at(-1)).toMatchObject({ state: 'cancelled', rejected: true })
  expect(abort).not.toHaveBeenCalled()
})

it("ends no turn when the person's own prompt has the same words", async () => {
  const f = await typed()
  await enter(f)
  await enter(f)
  const abort = vi.spyOn(f.transport, 'abort').mockReturnValue(true)
  f.control!.interrupt()
  await settle(f)
  for (const turn of ['one', 'two']) {
    await f.turn(turn, 'look at\n/work/a.txt')
    await settle(f)
  }
  expect(abort).not.toHaveBeenCalled()
})

it('returns a message the CLI dropped after it was called unconfirmed', async () => {
  const f = await typed()
  f.control!.interrupt()
  await settle(f)
  for (let i = 0; i < 3; i++) {
    f.pass(1900)
    await f.tick()
    ;(f.control as unknown as { submissions: { changed(): void } }).submissions.changed()
  }
  expect(states(f, 'one').at(-1)?.state).toBe('uncertain')
  expect(await enter(f)).toHaveProperty('drop')
  await settle(f)
  expect(states(f, 'one').at(-1)).toMatchObject({ state: 'cancelled', rejected: true })
})

it("gives the CLI the reason by which the chat knows the person's own stop", () => {
  expect(SHOWN).toBe(STOPPED_BEFORE_RUN)
})

it('compares the attachments of a prompt and of its receipt by one function', () => {
  const body = (run: unknown) => String(run).replace(/[\s;()]/g, '')
  expect(body(byModule)).toBe(body(byReceipt))
})

it('does not give back a message whose prompt went out in a form it does not know, and ends it as unconfirmed', async () => {
  for (const stopped of [false, true]) {
    const f = await typed()
    const text = 'look at\n/work/a.txt'
    await f.run('prompt.change', { text, cursor: 0, origin: { kind: 'engine' } })
    if (stopped) f.control!.interrupt()
    await settle(f)
    await f.run('prompt.change', { text: '', cursor: 0, origin: { kind: 'clear' } })
    const next = vi.fn(() => ({}))
    await f.run('prompt.submit', { text: 'a form of a later CLI', origin: { kind: 'composer' } }, next)
    expect(next).toHaveBeenCalledOnce()
    await f.turn('turn-one', 'a form of a later CLI')
    await settle(f)
    // Another Enter in the console.
    await f.run('prompt.change', { text: '', cursor: 0, origin: { kind: 'clear' } })
    await f.run('turn.complete', { turnId: 'turn-one', isAborted: false })
    for (let i = 0; i < 6; i++) {
      f.pass(3000)
      await settle(f, 1)
      ;(f.control as unknown as { submissions: { changed(): void } }).submissions.changed()
    }
    expect(states(f, 'one').some(({ rejected }) => rejected)).toBe(false)
    expect(states(f, 'one').at(-1)?.state).toBe('uncertain')
  }
})
