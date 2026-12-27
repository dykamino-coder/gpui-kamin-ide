// Only the very text the CLI put back is taken out of its composer: a person's text of the
// same words or size stays (returned-text.test-support.ts plays the CLI).
import { expect, it, vi } from 'vitest'
import { cli } from './returned-text.test-support'

const LONG = 'alpha\nbeta\ngamma\ndelta\nepsilon\nzeta'

it('leaves an equal line of the draft above a refused prompt', async () => {
  const f = await cli()
  await f.deliver('status', true, () => f.key('status\npending changes'))
  await f.pass()
  expect(f.composer()).toBe('status\npending changes')
})

it('takes out a collapsed paste that got no Enter', async () => {
  const f = await cli()
  expect(await f.armed(LONG)).toBe(true)
  await f.paste(LONG)
  f.giveUp()
  expect({ ready: await f.armed('second'), draft: f.composer() }).toEqual({ ready: true, draft: '' })
})

it('leaves a draft typed long after a stop that gave nothing back', async () => {
  const f = await cli()
  const prompt = await f.deliver('status')
  await f.start('a')
  f.key('unrelated')
  await f.stop('a', prompt!)
  await f.pass(6000)
  f.clear()
  f.key('status')
  expect({ ready: await f.armed('next'), draft: f.composer() }).toEqual({ ready: false, draft: 'status' })
})

it('leaves a paste of the person after a stop, of another size and of the same', async () => {
  for (const mine of ['0\n1\n2\n3\n4\n5\n6\n7\n8\n9', LONG.toUpperCase()]) {
    const f = await cli()
    const prompt = await f.deliver(LONG)
    await f.start('a')
    await f.paste(mine)
    const draft = f.composer()
    await f.stop('a', prompt!)
    await f.pass()
    expect(f.composer()).toBe(draft)
  }
})

it.each(['refused', 'abandoned'])('leaves a paste of the same size made while the hooks ran: %s', async (end) => {
  const f = await cli()
  if (end === 'refused') await f.deliver(LONG, true, () => f.paste(LONG.toUpperCase()))
  else {
    await f.armed(LONG)
    await f.paste(LONG)
    const { text, shown } = await f.take()
    await f.paste(LONG.toUpperCase())
    await f.cut(text)
    await f.put(`${f.composer()}\n${shown}`)
  }
  await f.pass()
  expect(f.composer()).toBe('[Pasted text #2 +5 lines]')
})

it('leaves a paste of the size of a message that never stood in the composer', async () => {
  const f = await cli()
  await f.plugin(LONG)
  await f.paste(LONG.toUpperCase())
  await f.pass()
  expect({ draft: f.composer(), returned: f.returned }).toEqual({ draft: '[Pasted text #1 +5 lines]', returned: [] })
})

it('takes the text out after a dialog that refused it, and not a word typed next to it', async () => {
  const f = await cli()
  await f.deliver('look at\nthis', true, () => f.dialog(true))
  await f.pass()
  expect(f.composer()).toBe('look at\nthis')
  f.key('\nmine')
  f.dialog(false)
  await f.pass()
  expect(f.composer()).toBe('mine')
})

it('leaves the words the person typed when the server had typed none of them', async () => {
  const f = await cli()
  await f.armed('status')
  f.giveUp(true)
  f.key('status')
  expect({ ready: await f.armed('next'), draft: f.composer() }).toEqual({ ready: false, draft: 'status' })
})

it('gives back a message whose Enter was lost', async () => {
  const f = await cli()
  await f.armed('first\none')
  await f.paste('first\none')
  expect(await f.armed('next')).toBe(false)
  await f.pass(5000)
  expect({ ready: await f.answered(), draft: f.composer(), returned: f.returned }).toEqual({
    ready: true,
    draft: '',
    returned: ['m1'],
  })
})

// ─── Not proven to be Bridge's: a text of the person's stays, whatever it looks like ───

const mine = async (f: Awaited<ReturnType<typeof cli>>, draft: string) => {
  await f.armed('second')
  await f.pass(6000)
  expect({ ready: await f.answered(), draft: f.composer() }).toEqual({ ready: false, draft })
}

it('leaves a paste of the same size made after a lost Enter', async () => {
  const f = await cli()
  await f.armed(LONG)
  await f.paste(LONG)
  await f.put('', 'clear')
  await f.paste(LONG.toUpperCase())
  await mine(f, '[Pasted text #2 +5 lines]')
})

it.each([
  ['show diff', 'showdiff'],
  ['show diff', 'show  diff'],
  ['show\ndiff', 'show diff'],
  ['show diff', 'Show diff'],
  ['show diff', 'show diff'], // also the same words, once the first ones were cleared
])('leaves what the person typed after a lost Enter of %j: %j', async (text, typed) => {
  const f = await cli()
  await f.armed(text)
  await f.paste(text)
  await f.pass()
  f.clear()
  await f.pass()
  f.key(typed)
  await mine(f, typed)
})

it('leaves a paste made after a stop that found the composer occupied', async () => {
  const f = await cli()
  const prompt = await f.deliver(LONG)
  await f.start('a')
  await f.paste(LONG.toUpperCase())
  await f.stop('a', prompt!)
  f.clear()
  await f.paste('1\n2\n3\n4\n5\n6')
  await f.pass()
  expect(f.composer()).toBe('[Pasted text #3 +5 lines]')
})

it('leaves a paste made right after a stop that gave nothing back', async () => {
  const f = await cli()
  await f.deliver(LONG)
  await f.start('a')
  await f.complete('a', true)
  await f.paste(LONG.toUpperCase())
  await f.pass()
  expect(f.composer()).toBe('[Pasted text #2 +5 lines]')
})

it('leaves a line of the draft equal to a message whose hooks run, when a picture is pasted to it', async () => {
  const f = await cli()
  let draft = ''
  await f.armed('status')
  await f.paste('status')
  const { text } = await f.take()
  await f.submit(text, undefined, async () => {
    await f.put('[Image #9] look\nstatus')
    await f.pass()
    draft = f.composer()
    return { text }
  })
  expect({ draft, returned: f.returned }).toEqual({ draft: '[Image #9] look\nstatus', returned: [] })
})

it.each([
  ['another picture', '[Image #7] look'],
  ['other blanks', 'look  at\nthis'],
])("runs the person's own prompt with %s while Bridge's stands in the composer", async (_name, text) => {
  const f = await cli()
  const sent = text.startsWith('[') ? 'look\n/work/a.png' : 'look at\nthis'
  await f.armed(sent)
  await f.paste(sent)
  await f.submit(text)
  await f.start('a', text)
  await f.pass()
  expect(f.turns).toEqual(['a undefined'])
})

it('knows a text that quotes the tags of the CLI', async () => {
  const f = await cli()
  const text = '[Image #1] is what the log says\nabout it'
  await f.deliver(text, true)
  expect(f.composer()).toBe(text)
  await f.pass()
  expect(f.composer()).toBe('')
})

it('takes out two pictures and a folded paste of a stopped turn', async () => {
  for (const text of ['look\n/work/a.png\n/work/b.png', LONG]) {
    const f = await cli()
    const prompt = await f.deliver(text)
    await f.start('a')
    await f.stop('a', prompt!)
    expect(f.composer()).toBe('')
  }
})

it.each([
  ['erased by keys', 'status', false],
  ['erased by keys', LONG, false],
  ['cleared by Ctrl+C', 'status', true],
  ['cleared by Ctrl+C', LONG, true],
])('gives back a message %s, and the same words after it are of the person: %j', async (_how, text, told) => {
  for (const stopped of [false, true]) {
    const f = await cli()
    await f.armed(text)
    await f.paste(text)
    await f.pass()
    if (stopped) await f.stopMessage('m1')
    if (told) await f.put('', 'clear')
    else f.clear()
    await f.pass()
    await f.paste(text)
    await f.pass()
    const again = await f.take()
    const next = vi.fn(() => ({ text: again.text }))
    await f.submit(again.text, undefined, next)
    await f.start('a', again.text)
    await f.pass()
    expect({ calls: next.mock.calls.length, turns: f.turns, returned: f.returned }).toEqual({
      calls: 1,
      turns: ['a undefined'],
      returned: ['m1'],
    })
  }
})

it('knows its picture by the number when the CLI reads it past another Enter', async () => {
  const f = await cli()
  await f.armed('look\n/work/a.png')
  await f.paste('look\n/work/a.png')
  const { text } = await f.take()
  f.key('mine')
  await f.take()
  await f.submit(text)
  await f.start('a', text)
  await f.pass()
  expect({ turns: f.turns, returned: f.returned }).toEqual({ turns: ['a m1'], returned: [] })
})

it('ends the stop of a message that Ctrl+C cleared, and drops it if the CLI still takes it', async () => {
  const f = await cli()
  await f.armed('status')
  await f.paste('status')
  await f.pass()
  await f.stopMessage('m1')
  const { text } = await f.take()
  await f.pass()
  expect(f.returned).toEqual([])
  await f.pass(6000)
  expect(f.returned).toEqual(['m1'])
  const next = vi.fn()
  expect(await f.submit(text, undefined, next)).toHaveProperty('drop')
  await f.pass()
  expect({ calls: next.mock.calls.length, returned: f.returned }).toEqual({ calls: 0, returned: ['m1'] })
})

it('takes no text for erased while a dialog hides the composer', async () => {
  const f = await cli()
  await f.armed('status')
  await f.paste('status')
  await f.pass()
  f.dialog(true)
  f.clear()
  await f.pass()
  f.key('status')
  f.dialog(false)
  await f.pass()
  const { text } = await f.take()
  await f.submit(text)
  await f.start('a', text)
  await f.pass()
  expect({ turns: f.turns, returned: f.returned }).toEqual({ turns: ['a m1'], returned: [] })
})
