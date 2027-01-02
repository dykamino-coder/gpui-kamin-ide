// W02: the editor selection read when listeners start is older than any
// selection event that arrived meanwhile; it must not replace a newer one.
import { activeTabId } from './tabs'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { activeSelection, applyEditorSelection, hostEditorSelection, readEditorSelections, seedEditorSelection } from './file-viewer'

const sel = (path: string) => ({ path, startLine: 1, endLine: 2, text: path }) as never
beforeEach(() => { activeTabId.value = 'a' })
afterEach(() => { hostEditorSelection.value = null })

it('a late initial read does not replace a selection event that came after it was asked', async () => {
  let answer!: (value: never) => void
  const seeded = seedEditorSelection('a', () => new Promise((resolve) => { answer = resolve }))
  applyEditorSelection('a', sel('new.ts'))
  answer({ tabId: 'a', selection: sel('old.ts') } as never)
  await seeded
  expect(activeSelection.value).toEqual(sel('new.ts'))
})

it('the initial read is used when no event came first, and a failed read changes nothing', async () => {
  await seedEditorSelection('a', async () => ({ tabId: 'a', selection: sel('first.ts') }))
  expect(activeSelection.value).toEqual(sel('first.ts'))
  await seedEditorSelection('a', async () => { throw new Error('no editor') })
  expect(activeSelection.value).toEqual(sel('first.ts'))
})
it('ignores focus changes in other chats, unscoped replies and late events', async () => {
  applyEditorSelection('a', sel('own.ts'))
  applyEditorSelection('b', null)
  applyEditorSelection('b', sel('other.ts'))
  expect(activeSelection.value).toEqual(sel('own.ts'))
  activeTabId.value = 'b'
  expect(activeSelection.value).toBeNull()
  await seedEditorSelection('b', async () => sel('legacy.ts'))
  expect(activeSelection.value).toBeNull()
  applyEditorSelection('b', sel('other.ts'))
  applyEditorSelection('a', null)
  expect(activeSelection.value).toEqual(sel('other.ts'))
  applyEditorSelection('b', null)
  expect(activeSelection.value).toBeNull()
})

it('a chat has its file in the frame it is opened, before the host answers', async () => {
  const never = () => new Promise<never>(() => {})
  const files: Record<string, string> = { c: 'read.ts', d: 'older.ts', e: 'closed.ts' }
  readEditorSelections(['c', 'd', 'e'], async id => ({ tabId: id, selection: sel(files[id]!) }))
  applyEditorSelection('d', sel('told.ts'))
  await Promise.resolve()
  readEditorSelections(['c', 'd'], never)
  for (const [id, file] of [['c', sel('read.ts')], ['d', sel('told.ts')], ['e', null]] as const) {
    activeTabId.value = id
    void seedEditorSelection(id, never)
    expect(activeSelection.value, id).toEqual(file)
  }
})
