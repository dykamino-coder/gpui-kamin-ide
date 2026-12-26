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

function drop(names: Array<{ name: string; folder?: boolean }>, text: string) {
  const files = names.map(({ name }) => {
    const file = new File(['abc'], name)
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new Uint8Array([97, 98, 99]).buffer })
    return file
  })
  const items = names.map(({ name, folder }, i) => ({ kind: 'file', getAsFile: () => files[i],
    webkitGetAsEntry: () => ({ name, isFile: !folder, isDirectory: !!folder,
      createReader: () => ({ readEntries: (ok: (page: []) => void) => ok([]) }) }) }))
  const event = new Event('drop', { cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files', 'text/plain'], files,
    items: [{ kind: 'string' }, ...items], getData: () => text } })
  act(() => { document.dispatchEvent(event) })
}

it('attaches a drop that names its paths by link, and copies only the image', async () => {
  saveDroppedFile.mockReset().mockResolvedValue('/uploads/shot.png')
  const root = document.createElement('div')
  const tab = 'drop-links'
  try {
    activeTabId.value = tab
    act(() => render(<DropTarget />, root))
    drop([{ name: 'big disk.vhdx' }, { name: 'Проект', folder: true }, { name: 'shot.png' }],
      'D:\\VM\\big disk.vhdx\nC:\\Работа\\Проект\n\\\\server\\share\\shot.png')
    await vi.waitFor(() => expect(draftValue(draftOwner(tab)).attachments).toHaveLength(3))
    expect(draftValue(draftOwner(tab)).attachments).toMatchObject([
      { path: 'D:\\VM\\big disk.vhdx', name: 'big disk.vhdx', ext: 'vhdx' },
      { path: 'C:\\Работа\\Проект', name: 'Проект', ext: '/' },
      { path: '/uploads/shot.png', name: 'shot.png' },
    ])
    expect(saveDroppedFile).toHaveBeenCalledTimes(1)
  } finally {
    act(() => render(null, root))
    activeTabId.value = null
    resetOwnedDraft(tab)
  }
})

it.each([
  ['text of another program', 'some words'],
  ['the path of another file', 'C:\\Users\\other.txt'],
  ['a name without a folder', 'note.txt'],
])('copies a dropped file when the drop carries %s', async (_what, text) => {
  saveDroppedFile.mockReset().mockResolvedValue('/uploads/note.txt')
  const root = document.createElement('div')
  const tab = 'drop-foreign'
  try {
    activeTabId.value = tab
    act(() => render(<DropTarget />, root))
    drop([{ name: 'note.txt' }], text)
    await vi.waitFor(() => expect(draftValue(draftOwner(tab)).attachments).toMatchObject([{ path: '/uploads/note.txt' }]))
  } finally {
    act(() => render(null, root))
    activeTabId.value = null
    resetOwnedDraft(tab)
  }
})
