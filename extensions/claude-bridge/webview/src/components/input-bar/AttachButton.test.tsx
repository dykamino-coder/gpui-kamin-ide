// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { activeTabId } from '../../signals/tabs'
import { bindOwnedDraft, draftOperations, draftOwner, draftValue, flushOwnedDraft, startDraftOperation } from '../../lib/draft-owner'
import { AttachButton } from './AttachButton'

const pick = vi.hoisted(() => vi.fn())
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ openFileDialog: pick }) }))
const root = document.createElement('div')
afterEach(() => {
  act(() => render(null, root))
  root.remove()
  for (const op of draftOperations.peek()) op.discard()
})

async function open(id: string) {
  activeTabId.value = id
  document.body.append(root)
  await act(() => render(<AttachButton />, root))
  await act(() => root.querySelector<HTMLButtonElement>('.attach-btn')!.click())
  await act(() => document.querySelector<HTMLButtonElement>('[role=menuitem]')!.click())
  return draftOperations.peek()[0]
}

it('commits one ordered selection to the original tab even after a later drop finishes first', async () => {
  let finish!: (files: { path: string }[]) => void
  pick.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const picker = await open('picker-order')
  const owner = picker.owner
  const apply = vi.fn()
  const detach = bindOwnedDraft(owner.tabId, apply)
  try {
    const drop = { path: '/later.txt', name: 'later.txt', ext: 'txt' }
    await startDraftOperation(owner, 'drop', async () => ({ attachments: [drop] })).done
    activeTabId.value = 'picker-other'
    apply.mockClear()
    const files = Array.from({ length: 100 }, (_, i) => ({ path: '/папка/' + i + '.png' }))
    finish(files)
    await picker.done
    expect(apply).toHaveBeenCalledTimes(1)
    expect(draftValue(owner).attachments.map(a => a.path)).toEqual([...files, drop].map(a => a.path))
    expect(draftValue(draftOwner('picker-other')).attachments).toEqual([])
    expect(draftOperations.peek()).toHaveLength(0)
  } finally { detach(); flushOwnedDraft(owner) }
})

it('ignores a native picker result after cancellation', async () => {
  let finish!: (files: { path: string }[]) => void
  pick.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const picker = await open('picker-cancel')
  picker.discard()
  finish([{ path: '/cancelled.txt' }])
  await picker.done
  expect(draftValue(picker.owner).attachments).toEqual([])
  expect(draftOperations.peek()).toHaveLength(0)
})
