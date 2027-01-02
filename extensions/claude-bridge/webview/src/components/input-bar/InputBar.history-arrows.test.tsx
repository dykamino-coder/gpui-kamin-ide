// @vitest-environment jsdom
// Arrow Up brings an earlier message as it was written, and never takes a key
// the text itself needs.
import { act } from 'preact/test-utils'
import { expect, it } from 'vitest'
import { enter, field, mount, openTab, pressNow, type } from './input-bar.test-support'
import { attachActiveFile, hostEditorSelection } from '../../signals/file-viewer'

const press = (key: string, init: KeyboardEventInit = {}) => act(() => { pressNow(key, init) })

it('brings the words without the file that was attached to them', async () => {
  const id = openTab('history-arrows')
  await mount()
  const before = attachActiveFile.peek()
  try {
    attachActiveFile.value = true
    hostEditorSelection.value = { tabId: id, selection: { path: '/a.ts', startLine: 1, endLine: 2, text: 'selected' } }
    await type('explain this')
    await enter()
    expect(field().value).toBe('')
    await press('ArrowUp')
    expect(field().value).toBe('explain this')
  } finally {
    hostEditorSelection.value = null
    attachActiveFile.value = before
  }
})

it('leaves an arrow with Shift, and one that lets go of a selection, to the field', async () => {
  openTab('history-arrows-selection')
  await mount()
  await type('sent before')
  await enter()
  await type('a new text')
  field().setSelectionRange(10, 10)
  await press('ArrowUp', { shiftKey: true })
  expect(field().value).toBe('a new text')
  field().setSelectionRange(2, 5)
  await press('ArrowUp')
  expect(field().value).toBe('a new text')
  field().setSelectionRange(5, 5)
  await press('ArrowUp')
  expect(field().value).toBe('sent before')
})