// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { sameDraft } from './use-held-send'

it('accepts a synchronized copy but rejects changed text or a replacement at the same path', () => {
  const file = { path: '/item', name: 'item', ext: '', dataUri: 'first' }
  const draft = { text: 'review', attachments: [file] }
  expect(sameDraft(draft, structuredClone(draft))).toBe(true)
  expect(sameDraft(draft, { ...draft, text: 'later' })).toBe(false)
  expect(sameDraft(draft, { ...draft, attachments: [{ ...file, dataUri: 'second' }] })).toBe(false)
  expect(sameDraft(draft, { ...draft, attachments: [] })).toBe(false)
})
