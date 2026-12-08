import { expect, it } from 'vitest'
import { withReturned } from './draft-owner'

// Returned messages were written before what the composer holds now: they go
// in front of it, in the order they were sent, attachments included.

const file = (path: string) => ({ path, name: path, ext: 'txt' })

it('puts returned messages before the current text, in their own order', () => {
  const current = { text: 'typed after', attachments: [file('mine')] }
  const one = withReturned(current, { text: 'queued one', attachments: [file('a')] })
  expect(one.draft).toEqual({ text: 'queued one\ntyped after', attachments: [file('a'), file('mine')] })
  const two = withReturned(one.draft, { text: 'queued two', attachments: [file('b')] }, one.block)
  expect(two.draft).toEqual({ text: 'queued one\nqueued two\ntyped after', attachments: [file('a'), file('b'), file('mine')] })
})

it('starts a new block at the top once the returned text was edited', () => {
  const first = withReturned({ text: '', attachments: [] }, { text: 'old return', attachments: [] })
  const edited = { text: 'rewritten by the user', attachments: [] }
  expect(withReturned(edited, { text: 'new return', attachments: [] }, first.block).draft.text)
    .toBe('new return\nrewritten by the user')
})

it('keeps an attachment already in the draft once', () => {
  const draft = { text: 'x', attachments: [file('same')] }
  expect(withReturned(draft, { text: 'y', attachments: [file('same')] }).draft.attachments).toEqual([file('same')])
})
