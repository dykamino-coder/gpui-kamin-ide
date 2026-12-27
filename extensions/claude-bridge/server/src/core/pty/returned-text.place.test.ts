// Only the very text the CLI put back is taken out of its composer: a person's text of the
// same words or size stays (returned-text.test-support.ts plays the CLI).
import { expect, it } from 'vitest'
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
