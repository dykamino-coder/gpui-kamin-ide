// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { activeTabId } from '../signals/tabs'
import { draftOperations, draftOwner, draftValue, resetOwnedDraft } from '../lib/draft-owner'
import { useClipboardPaste } from './useClipboardPaste'

const bridge = vi.hoisted(() => ({ saveDroppedFile: vi.fn(), readClipboardFiles: vi.fn() }))
vi.mock('./useBridge', () => ({ useBridge: () => bridge }))

const root = document.createElement('div')
const tab = 'paste-links'
let onPaste: (e: ClipboardEvent) => void
function Composer() { onPaste = useClipboardPaste().onPaste; return null }

beforeEach(() => {
  activeTabId.value = tab
  bridge.saveDroppedFile.mockReset().mockImplementation(async (_bytes, name) => '/uploads/' + name)
  bridge.readClipboardFiles.mockReset()
  act(() => render(<Composer />, root))
})
afterEach(() => {
  act(() => render(null, root))
  activeTabId.value = null
  resetOwnedDraft(tab)
})

function paste(names: string[], folders: string[] = []) {
  const files = [...names, ...folders].map(name => {
    const file = new File(['abc'], name)
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new Uint8Array([97, 98, 99]).buffer })
    return file
  })
  const items = files.map(file => ({ kind: 'file', getAsFile: () => file,
    webkitGetAsEntry: () => ({ name: file.name, isFile: !folders.includes(file.name), isDirectory: folders.includes(file.name) }) }))
  const preventDefault = vi.fn()
  onPaste({ clipboardData: { files, items }, preventDefault } as unknown as ClipboardEvent)
  return preventDefault
}
const attached = () => draftValue(draftOwner(tab)).attachments

it('links pasted files and folders to their originals', async () => {
  bridge.readClipboardFiles.mockResolvedValue(['D:\\VM\\disk.vhdx', 'D:\\VM\\logs'])
  expect(paste(['disk.vhdx'], ['logs'])).toHaveBeenCalled()
  expect(draftOperations.value).toHaveLength(1)
  await vi.waitFor(() => expect(attached()).toMatchObject([
    { path: 'D:\\VM\\disk.vhdx', name: 'disk.vhdx', ext: 'vhdx' }, { path: 'D:\\VM\\logs', name: 'logs', ext: '/' },
  ]))
  expect(bridge.saveDroppedFile).not.toHaveBeenCalled()
})

it.each([
  ['holds other files by now', async () => ['C:\\other.txt']],
  ['cannot be read', async () => { throw new Error('unavailable') }],
])('copies the pasted file when the clipboard %s', async (_what, read) => {
  bridge.readClipboardFiles.mockImplementation(read)
  paste(['note.txt'])
  await vi.waitFor(() => expect(attached()).toMatchObject([{ path: '/uploads/note.txt' }]))
})

it('saves a pasted screenshot without asking for paths', async () => {
  paste(['image.png'])
  await vi.waitFor(() => expect(attached()).toMatchObject([{ path: '/uploads/image.png' }]))
  expect(bridge.readClipboardFiles).not.toHaveBeenCalled()
})
