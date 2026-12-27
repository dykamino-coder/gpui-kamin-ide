// What Bridge takes out of the CLI's composer, and what it leaves there
// (returned-text.test-support.ts plays the CLI).
import { expect, it } from 'vitest'
import { cli, FILE } from './returned-text.test-support'

it.each([
  ['two rows', 'REFUSE one\ntwo'],
  ['an attachment', `REFUSE file\n${FILE}`],
  ['six rows', `REFUSE ${'word '.repeat(90)}`],
  ['a collapsed paste', 'REFUSE\nb\nc\nd\ne\nf'],
  ['an image', 'REFUSE see\n/home/workspace/.bridge-uploads/0f3c/payload/pic.png'],
  ['tabs and blank rows', 'REFUSE\ta\n\n  b — «ц»'],
])('takes a refused message out of the composer: %s', async (_name, text) => {
  const f = await cli()
  await f.deliver(text, true)
  expect(f.composer()).not.toBe('')
  await f.pass()
  expect(f.composer()).toBe('')
  await f.deliver(`next\n${FILE}`)
  expect(f.sent.at(-1)).toBe(`next\n${FILE}`)
})

it('sends the refused message again at once', async () => {
  const f = await cli()
  await f.deliver(`REFUSE\n${FILE}`, true)
  await f.deliver(`REFUSE\n${FILE}`)
  expect(f.sent).toEqual([`REFUSE\n${FILE}`, `REFUSE\n${FILE}`])
})

it('keeps what the person typed while the hooks ran, and the next message waits for it', async () => {
  const f = await cli()
  await f.deliver(`REFUSE\n${FILE}`, true, () => f.key('my own\nwords'))
  await f.pass()
  expect(f.composer()).toBe('my own\nwords')
  expect(await f.armed('next')).toBe(false)
  expect(f.waiting).toContain('draft')
  f.clear()
  expect(await f.answered()).toBe(true)
})

it('types nothing while the hooks of the message before still run', async () => {
  const f = await cli()
  let early: boolean | undefined
  await f.deliver(`REFUSE\n${FILE}`, true, async () => (early = await f.armed('next')))
  expect(early).toBe(false)
  expect(f.composer()).toContain(FILE)
  // The arm sent meanwhile is answered only now, over an empty composer.
  expect(await f.answered()).toBe(true)
  expect(f.composer()).toBe('')
})

it('types nothing while the CLI has not taken the message before from its composer', async () => {
  const f = await cli()
  await f.armed('first')
  await f.paste('first')
  const prompt = await f.take()
  expect(await f.armed('next')).toBe(false)
  f.key(prompt.shown)
  await f.enter()
  await f.start('a')
  await f.finish('a')
  expect(await f.answered()).toBe(true)
})

it('waits no longer than five seconds for a text the CLI never takes', async () => {
  const f = await cli()
  await f.armed('swallowed')
  expect(await f.armed('next')).toBe(false)
  await f.pass(5000)
  expect(await f.answered()).toBe(true)
})

it('types the next message at once when the one before got no Enter', async () => {
  const f = await cli()
  await f.armed('taken\nback')
  await f.paste('taken\nback')
  f.giveUp()
  expect(await f.armed('next')).toBe(true)
  expect(f.composer()).toBe('')
})

it('leaves a refused prompt that was typed in the console', async () => {
  const f = await cli()
  f.key('REFUSE mine')
  await f.enter(true)
  await f.pass()
  expect(f.composer()).toBe('REFUSE mine')
})

it('takes out a message stopped before its answer, with those queued behind it', async () => {
  const f = await cli()
  const first = await f.deliver(`first\n${FILE}`)
  await f.start('a')
  const second = await f.deliver(`second\n${FILE}`)
  const third = await f.deliver('third\nx')
  f.queue(second!, third!)
  await f.stop('a', first!)
  expect(f.composer()).toBe('')
})

it('takes out a message whose hooks Esc left without an answer', async () => {
  const f = await cli()
  await f.armed('slow\nhook')
  await f.paste('slow\nhook')
  await f.abandon()
  expect(f.composer()).toBe('slow\nhook')
  await f.pass()
  expect({ draft: f.composer(), returned: f.returned }).toEqual({ draft: '', returned: ['m1'] })
})

it('reads the composer only while a text may come back', async () => {
  const f = await cli()
  await f.deliver('hello\nagain')
  await f.start('a')
  await f.finish('a')
  await f.pass()
  const before = f.reads.mock.calls.length
  for (let i = 0; i < 20; i++) await f.pass()
  expect(f.reads.mock.calls.length).toBe(before)
})

it('names the message of a turn, also for one the CLI submits anew', async () => {
  const f = await cli()
  await f.deliver('first\nx')
  await f.start('a')
  // The turn it was sent into is stopped while its hooks run: the CLI submits it again later.
  await f.armed('second\nx', true)
  await f.paste('second\nx')
  const prompt = await f.take()
  await f.cut(prompt.text, 'a')
  await f.complete('a', true)
  expect(await f.stopMessage('m2')).toBe('too late')
  await f.submit(prompt.text)
  await f.start('b', prompt.text)
  // Queued ones run together; the turn names the last.
  await f.deliver('third\nx')
  await f.deliver('fourth\nx')
  await f.finish('b')
  await f.start('c', 'fourth\nx')
  await f.pass()
  expect(f.turns).toEqual(['a m1', 'b m2', 'c m5'])
})
