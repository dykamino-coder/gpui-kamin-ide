import { FOLDER_BATCH, FOLDER_CHUNK_BYTES, type FolderItem } from '@kamin/bridge-contracts/folder-transfer'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { encodeBase64 } from '@kamin/bridge-ui/base64'
import { startDraftOperation, type DraftOwner } from './draft-owner'
import { ownErrors } from './own-errors'

export const FOLDER_EXT = '/'

type Member = { path: string[]; file?: File }
type Folder = { name: string; members: () => AsyncIterable<Member> }
export function folderAttachment(path: string, name: string) {
  return { path, name, ext: FOLDER_EXT }
}

// Chromium returns at most one directory page at a time. Keep reading until
// the empty page; even an empty subdirectory is part of the selection.
async function* walk(dir: FileSystemDirectoryEntry, parent: string[] = []): AsyncGenerator<Member> {
  const reader = dir.createReader()
  for (;;) {
    const page = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail))
    if (!page.length) return
    for (const entry of page) {
      const path = [...parent, entry.name]
      if (entry.isDirectory) {
        yield { path }
        yield* walk(entry as FileSystemDirectoryEntry, path)
      } else {
        const file = await new Promise<File>((ok, fail) => (entry as FileSystemFileEntry).file(ok, fail))
        yield { path, file }
      }
    }
  }
}

export function droppedFolder(dir: FileSystemDirectoryEntry): Folder {
  return { name: dir.name, members: () => walk(dir) }
}

export function pickedFolder(files: File[]): Folder {
  const name = files[0]?.webkitRelativePath.split('/')[0]
  if (!name) throw new Error('The browser did not provide a folder path.')
  return { name, async *members() {
    for (const file of files) {
      const [root, ...path] = file.webkitRelativePath.split('/')
      if (root !== name || !path.length) throw new Error('Unexpected folder path')
      yield { path, file }
    }
  } }
}

export function attachFolder(bridge: KaminBridgeApi, folder: Folder, owner: DraftOwner) {
  // A failure stays on the item in the input.
  const host = ownErrors(bridge)
  return startDraftOperation(owner, folder.name, async (_operation, signal) => {
    const id = await host.transferFolder({ op: 'begin', name: folder.name })
    let items: FolderItem[] = []
    let size = 0
    async function flush() {
      signal.throwIfAborted()
      if (items.length) await host.transferFolder({ op: 'write', id, items })
      signal.throwIfAborted()
      items = []
      size = 0
    }
    try {
      signal.throwIfAborted()
      for await (const { file, path } of folder.members()) {
        signal.throwIfAborted()
        if (items.length >= FOLDER_BATCH) await flush()
        if (!file) { items.push({ path }); continue }
        let offset = 0
        do {
          const end = Math.min(file.size, offset + FOLDER_CHUNK_BYTES)
          if (size + end - offset > FOLDER_CHUNK_BYTES) await flush()
          signal.throwIfAborted()
          const bytes = new Uint8Array(await file.slice(offset, end).arrayBuffer())
          signal.throwIfAborted()
          if (bytes.length !== end - offset) throw new Error('File changed during folder upload')
          items.push({ path, offset, data: encodeBase64(bytes) })
          size += bytes.length
          offset = end
        } while (offset < file.size)
      }
      await flush()
      signal.throwIfAborted()
      const path = await host.transferFolder({ op: 'finish', id })
      if (!path) throw new Error('Folder was not saved')
      return { attachments: [folderAttachment(path, folder.name)] }
    } catch (error) {
      await host.transferFolder({ op: 'abort', id }).catch(() => {})
      throw error
    }
  })
}
