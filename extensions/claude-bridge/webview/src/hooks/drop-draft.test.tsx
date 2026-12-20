// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it, vi } from 'vitest'
import { activeTabId } from '../signals/tabs'
import { draftOwner, draftValue, resetOwnedDraft } from '../lib/draft-owner'
import { useDragDrop } from './useDragDrop'
import { AttachmentsArea } from '../components/input-bar/AttachmentsArea'
import { pendingAttachments } from '../signals/ui'

const saveDroppedFile = vi.hoisted(() => vi.fn())
vi.mock('./useBridge', () => ({ useBridge: () => ({ saveDroppedFile }) }))

it('keeps hover across nested elements without redrawing the chat on each movement', () => {
  const root = document.createElement('div')
  let renders = 0
  function Counted() {
    renders++
    const { isDragging } = useDragDrop()
    return <div>{isDragging ? 'hover' : 'idle'}</div>
  }
  const fire = (name: string) => act(() => {
    const event = new Event(name, { cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'] } })
    document.dispatchEvent(event)
  })
  try {
    act(() => render(<Counted />, root))
    fire('dragenter')
    const entered = renders
    for (let i = 0; i < 20; i++) {
      fire('dragenter')
      fire('dragleave')
    }
    expect(root.textContent).toBe('hover')
    expect(renders).toBe(entered)
    fire('dragleave')
    expect(root.textContent).toBe('idle')
  } finally { act(() => render(null, root)) }
})

it('removes only the selected attachments before the next render', () => {
  const root = document.createElement('div')
  const saved = pendingAttachments.value
  const files = ['one', 'two', 'three'].map(path => ({ path, name: 'same.txt', ext: 'txt' }))
  try {
    pendingAttachments.value = files
    act(() => render(<AttachmentsArea />, root))
    const buttons = root.querySelectorAll<HTMLButtonElement>('.attachment-remove')
    act(() => {
      buttons[0].click()
      buttons[1].click()
    })
    expect(pendingAttachments.value).toEqual([files[2]])
  } finally {
    act(() => render(null, root))
    pendingAttachments.value = saved
  }
})

function DropTarget() {
  const { isDragging } = useDragDrop()
  return <div>{isDragging ? 'hover' : 'idle'}</div>
}

it.each(['list', 'entry'])('saves a drop from the %s to its original draft across a tab switch', async source => {
  saveDroppedFile.mockClear()
  const root = document.createElement('div')
  const first = 'drop-first'
  const second = 'drop-second'
  const file = new File(['abc'], 'note.txt')
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new Uint8Array([97, 98, 99]).buffer })
  const entry = { isFile: true, name: file.name, file: (ok: (f: File) => void) => ok(file) }
  const item = { kind: 'file', getAsFile: () => null, webkitGetAsEntry: () => entry }
  const transfer = { types: ['Files'], files: source === 'list' ? [file] : [], items: [item], dropEffect: 'none' }
  const fire = (name: string) => act(() => {
    const event = new Event(name, { cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: transfer })
    document.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })
  try {
    activeTabId.value = first
    saveDroppedFile.mockResolvedValue('/uploads/note.txt')
    act(() => render(<DropTarget />, root))
    fire('dragenter')
    expect(root.textContent).toBe('hover')
    fire('drop')
    activeTabId.value = second
    expect(root.textContent).toBe('idle')
    await vi.waitFor(() => expect(draftValue(draftOwner(first)).attachments).toEqual([
      expect.objectContaining({ path: '/uploads/note.txt', name: 'note.txt' }),
    ]))
    expect(saveDroppedFile).toHaveBeenCalledExactlyOnceWith('YWJj', 'note.txt', expect.any(String))
    expect(draftValue(draftOwner(second)).attachments).toEqual([])
  } finally {
    act(() => render(null, root))
    activeTabId.value = null
    resetOwnedDraft(first)
    resetOwnedDraft(second)
  }
})
