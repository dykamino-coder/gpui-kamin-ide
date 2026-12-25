import { expect, it } from 'vitest'
import { draftOf } from '@kamin/bridge-contracts/workspace-draft'
import { draftOwner, draftValue, resetOwnedDraft, retainOwnedDrafts, returnToDraft, writeDraft } from './draft-owner'
import { withReturned } from '@kamin/bridge-submissions'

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

it('does not split a word that starts with the former returned text', () => {
  const prior = { text: 'test', attachments: 0 }
  const edited = { text: 'testing again', attachments: [] }
  expect(withReturned(edited, { text: 'retry', attachments: [] }, prior).draft.text).toBe('retry\ntesting again')
})

it('reuses untouched attachment lists when a message returns', () => {
  const draft = { text: 'typed', attachments: [file('same')] }
  for (const attachments of [[], [file('same')]]) {
    expect(withReturned(draft, { text: 'back', attachments }).draft.attachments).toBe(draft.attachments)
  }
})

it('starts a fresh return block after the user clears a draft', () => {
  const id = 'cleared'
  returnToDraft(id, 'old', { text: 'first', attachments: [] })
  resetOwnedDraft(id)
  const owner = draftOwner(id)
  writeDraft(owner, { text: 'first version', attachments: [] })
  returnToDraft(id, 'new', { text: 'second', attachments: [] })
  expect(draftValue(owner).text).toBe('second\nfirst version')
})

it('forgets return IDs and order when a closed tab ID is reused', () => {
  const id = 'reused'
  retainOwnedDrafts([id])
  returnToDraft(id, 'same', { text: 'prior', attachments: [] })
  retainOwnedDrafts([])
  retainOwnedDrafts([id])
  expect(returnToDraft(id, 'same', { text: 'fresh', attachments: [] })).toBe(true)
  expect(draftValue(draftOwner(id)).text).toBe('fresh\nprior')
})

it('keeps the first complete reference for each exact path and reports invalid entries', () => {
  const attachments = Array.from({ length: 2000 }, (_, i) => file('/d/' + i))
  const checked = draftOf({ text: '', attachments: [{ path: '/d/0' }, ...attachments,
    { ...file('/d/0'), name: 'duplicate' }, file('/D/0')] })
  expect(checked?.unrestored).toEqual(['0'])
  expect(checked?.draft.attachments).toEqual([...attachments, file('/D/0')])
})

it('keeps an attachment already in the draft once', () => {
  const draft = { text: 'x', attachments: [file('same')] }
  expect(withReturned(draft, { text: 'y', attachments: [file('same')] }).draft.attachments).toEqual([file('same')])
})
