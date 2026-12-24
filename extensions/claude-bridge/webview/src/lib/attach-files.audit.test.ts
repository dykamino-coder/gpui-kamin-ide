import { afterEach, expect, it, vi } from 'vitest'
vi.mock('./webview-api', () => ({ isBrowserHost: () => true }))
vi.mock('./storage', () => ({ storage: { batch: (apply: () => void) => apply(), getItem: () => null, setItem() {}, removeItem() {} } }))
vi.mock('../utils/resize-image', () => ({ resizeImage: vi.fn() }))
import { resizeImage } from '../utils/resize-image'
import { splitDroppedFolders } from './transfer-files'
import { attachFolder, droppedFolder } from './attach-folder'
import { attachFiles } from './attach-files'
import { draftOwner, draftValue, draftOperations } from './draft-owner'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
afterEach(() => { for (const op of draftOperations.peek()) op.discard(); vi.restoreAllMocks() })
it('saves both namesakes once when the partial FileList contains only the second object', async () => {
  const owner = draftOwner('partial-twins')
  const twins = ['a', 'b'].map(text => new File([text], 'same.txt'))
  const items = twins.map(file => ({ kind: 'file', getAsFile: () => file }))
  const dt = { items, files: [twins[1]] } as unknown as DataTransfer
  const saveDroppedFile = vi.fn(async (data: string) => '/saved/' + data)
  attachFiles({ saveDroppedFile } as unknown as KaminBridgeApi, splitDroppedFolders(dt).files, owner)
  await Promise.all(draftOperations.peek().filter(op => op.owner === owner).map(op => op.done))
  expect(draftValue(owner).attachments.map(file => file.path).sort()).toEqual(['/saved/YQ==', '/saved/Yg=='])
})

it('does not let discarding a queued item start another read during a large save', async () => {
  const owner = draftOwner('queued-cancel')
  let finish!: () => void
  const first = new Promise<void>(resolve => { finish = resolve })
  const saveDroppedFile = vi.fn(async (_data: string, name: string) => {
    if (name === 'one') await first
    return '/saved/' + name
  })
  attachFiles({ saveDroppedFile } as unknown as KaminBridgeApi, ['one', 'two', 'three'].map(n => new File([n], n)), owner)
  const ops = draftOperations.peek().filter(op => op.owner === owner)
  ops[1].discard()
  try {
    await vi.waitFor(() => expect(saveDroppedFile).toHaveBeenCalled())
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    expect(saveDroppedFile.mock.calls.map(c => c[1])).toEqual(['one'])
  } finally {
    finish()
    await Promise.all(ops.map(op => op.done))
  }
  expect(draftValue(owner).attachments.map(a => a.name)).toEqual(['one', 'three'])
})

it('aborts a cancelled folder before opening a directory reader after a slow begin', async () => {
  const owner = draftOwner('cancel-begin')
  const createReader = vi.fn(() => { throw new Error('unexpected read') })
  const folder = droppedFolder({ name: 'dir', createReader } as unknown as FileSystemDirectoryEntry)
  const transferFolder = vi.fn(async (_req: { op: string }) => 'id')
  const op = attachFolder({ transferFolder } as unknown as KaminBridgeApi, folder, owner)
  op.discard()
  await vi.waitFor(() => expect(transferFolder.mock.calls.map(c => c[0].op)).toEqual(['begin', 'abort']))
  expect(createReader).not.toHaveBeenCalled()
})

it('skips unreadable oversized uploads before allocating and keeps the next file', async () => {
  const owner = draftOwner('large-file')
  const arrayBuffer = vi.fn(async () => new ArrayBuffer(0))
  const saveDroppedFile = vi.fn(async () => '/saved/empty.txt')
  attachFiles({ saveDroppedFile } as unknown as KaminBridgeApi, [
    { name: 'huge.bin', size: 8 * 1024 * 1024 + 1, arrayBuffer } as unknown as File,
    new File([], 'empty.txt'),
  ], owner)
  await Promise.all(draftOperations.peek().filter(op => op.owner === owner).map(op => op.done))
  expect(arrayBuffer).not.toHaveBeenCalled()
  expect(draftOperations.peek().find(op => op.owner === owner)?.error).toMatch(/8 MiB/)
  expect(saveDroppedFile).toHaveBeenCalledOnce()
  expect(draftValue(owner).attachments.map(a => a.name)).toEqual(['empty.txt'])
})

// Owner plan task 2: no empty attachments. An upload that the link cut, or a
// host that saved nothing, leaves no chip without a file; the error is on that
// file's operation and the other files of the drop are kept whole.
it('adds no attachment for an upload the link cut or the host did not save', async () => {
  const owner = draftOwner('no-empty')
  const saveDroppedFile = vi.fn(async (_data: string, name: string) => {
    if (name === 'cut.txt') throw new Error('Connection lost')
    return name === 'unsaved.txt' ? '' : '/saved/' + name
  })
  attachFiles({ saveDroppedFile } as unknown as KaminBridgeApi,
    ['before.txt', 'cut.txt', 'unsaved.txt', 'after.txt'].map(name => new File([name], name)), owner)
  const ops = draftOperations.peek().filter(op => op.owner === owner)
  await Promise.all(ops.map(op => op.done))
  const attachments = draftValue(owner).attachments
  expect(attachments.map(a => a.name)).toEqual(['before.txt', 'after.txt'])
  expect(attachments.every(a => !!a.path && !!a.name)).toBe(true)
  expect(draftOperations.peek().filter(op => op.owner === owner).map(op => op.error)).toEqual([
    expect.stringMatching(/Connection lost/),
    expect.stringMatching(/did not save/),
  ])
})

it.each([true, false])('B3/B4: keeps usable physical bytes and extension (resize succeeds=%s)', async success => {
  const readOriginal = vi.fn(async () => new TextEncoder().encode('original').buffer)
  const owner = draftOwner('image-' + success)
  vi.mocked(resizeImage).mockImplementation(async () => { if (!success) throw new Error('unsupported decoder'); return new Blob(['JPEG'], { type: 'image/jpeg' }) })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const saveDroppedFile = vi.fn(async (_bytes, name) => '/saved/' + name)
  attachFiles({ saveDroppedFile } as unknown as KaminBridgeApi,
    [{ name: 'source.webp', type: 'image/webp', size: success ? 10 * 1024 * 1024 : 8, arrayBuffer: readOriginal } as unknown as File], owner)
  await Promise.all(draftOperations.peek().filter(op => op.owner === owner).map(op => op.done))
  expect(draftOperations.peek().filter(op => op.owner === owner)).toEqual([])
  expect(readOriginal).toHaveBeenCalledTimes(success ? 0 : 1)
  expect(saveDroppedFile.mock.calls[0].slice(0, 2)).toEqual(success ? ['SlBFRw==', 'source.jpg'] : [btoa('original'), 'source.webp'])
  expect(draftValue(owner).attachments[0].name).toBe('source.webp')
})
