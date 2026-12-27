// A plain message goes out as one the person entered (INC-2026-0346): only then does the CLI
// (2.1.354, live) tell the model of the environment, the skills, the agents and the tools.
import { expect, it, vi } from 'vitest'
import { fixture } from './cli-mod-module.test-support'
import { afterChange } from '../../cli-mod/hooks/composer.js'
import { cutShort } from '../../cli-mod/hooks/own-text.js'

type Fixture = Awaited<ReturnType<typeof fixture>>
const last = (f: Fixture, id: string) => f.frames.findLast((frame) => frame.id === id)

async function sent(f: Fixture, text: string, id = 'one') {
  const calls = f.submit.mock.calls.length
  expect(f.control!.submit(text, id)).toBe(true)
  await vi.waitFor(async () => {
    await f.tick()
    expect(f.submit.mock.calls.length).toBe(calls + 1)
  })
  return f.submit.mock.calls.at(-1)![0]
}

it.each([
  ['a word', 'hello there', 'hello there '],
  ['a shell mark', '!echo hi', ' !echo hi '],
  ['an open menu', 'use /comp', 'use /comp '],
  ['a word that ends the CLI', 'exit', 'exit. '],
  ['what the composer rewrites', '\ta\u200bb e\u0301', '     ab \u00e9 '],
])('enters %s, and the CLI gets the very message', async (_name, text, stood) => {
  const f = await fixture(true)
  expect(await sent(f, text)).toEqual({ text }) // not `asUser`: the CLI took it from its composer
  expect(f.entered).toEqual([stood])
  expect((await f.composer()).text).toBe('')
})

it("leaves the person's draft alone: the plugin submits the message past it", async () => {
  const f = await fixture(true)
  f.run('prompt.change', { text: 'mine', origin: { kind: 'keys' } })
  expect(await sent(f, 'hello')).toEqual({ text: 'hello', asUser: true })
  expect(f.entered).toEqual([])
  expect((await f.composer()).text).toBe('mine')
})

it.each(['hello', '\thello'])('tells the server that the CLI refused %j', async (text) => {
  const f = await fixture(true)
  const uncertain = vi.spyOn(f.transport, 'onUncertain')
  f.submit.mockResolvedValue({ drop: 'the prompt was not taken' })
  await sent(f, text)
  await f.tick()
  await f.tick()
  expect(uncertain).toHaveBeenCalledWith('one', true)
})

it('takes a message back before the module filled the composer', async () => {
  const f = await fixture(true)
  f.transport.submit('later', vi.fn(), 'one')
  const pending = (f.transport as unknown as { pending: Map<number, { command: { kind: string } }> }).pending
  pending.clear()
  pending.set(9, { command: { kind: 'fill', submissionId: 'one' } } as never)
  // The terminal's transaction holds the message now, and only it can give it up.
  expect(f.transport.withdrawSubmission('one')).toBe(false)
  expect(last(f, 'one')).toBeUndefined()
})

const LONG = 'word '.repeat(3000) + 'end'
const CUT = `${LONG.slice(0, 500)}[...Truncated text #3 +1 lines...]${LONG.slice(-500)}`

it('knows a text that the CLI shows cut short, and only that text', () => {
  expect(cutShort(LONG, CUT)).toBe(true)
  expect(cutShort(LONG, `${CUT}!`)).toBe(false)
  expect(cutShort('another ' + LONG, CUT)).toBe(false)
  expect(cutShort(LONG, LONG)).toBe(false)
  const before = `mine\n${LONG}`
  expect(afterChange([{ start: 5, text: LONG }], before, `mine\n${CUT}`)).toEqual([{ start: 5, text: CUT }])
  // The person's edit inside it makes it theirs.
  expect(afterChange([{ start: 0, text: LONG }], LONG, LONG.replace('word word', 'word, word'))).toEqual([])
})

it('empties the composer of a long message that came back cut short', async () => {
  const f = await fixture(true)
  let answer!: (result: object) => void
  f.submit.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
  await sent(f, LONG)
  answer({ drop: 'refused' })
  await vi.waitFor(async () => expect((await f.composer()).text).toBe(LONG))
  f.run('prompt.change', { text: CUT, origin: { kind: 'engine' } })
  await f.tick()
  expect((await f.composer()).text).toBe('')
})
