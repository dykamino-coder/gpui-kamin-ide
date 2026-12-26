// W02: the editor selection read when listeners start is older than any
// selection event that arrived meanwhile; it must not replace a newer one.
import { afterEach, expect, it } from 'vitest'
import { applyEditorSelection, hostEditorSelection, seedEditorSelection } from './file-viewer'

const sel = (path: string) => ({ path, startLine: 1, endLine: 2, text: path }) as never
afterEach(() => { hostEditorSelection.value = null })

it('a late initial read does not replace a selection event that came after it was asked', async () => {
  let answer!: (value: never) => void
  const seeded = seedEditorSelection(() => new Promise((resolve) => { answer = resolve }))
  applyEditorSelection(sel('new.ts'))
  answer(sel('old.ts'))
  await seeded
  expect(hostEditorSelection.value).toEqual(sel('new.ts'))
})

it('the initial read is used when no event came first, and a failed read changes nothing', async () => {
  await seedEditorSelection(async () => sel('first.ts'))
  expect(hostEditorSelection.value).toEqual(sel('first.ts'))
  await seedEditorSelection(async () => { throw new Error('no editor') })
  expect(hostEditorSelection.value).toEqual(sel('first.ts'))
})