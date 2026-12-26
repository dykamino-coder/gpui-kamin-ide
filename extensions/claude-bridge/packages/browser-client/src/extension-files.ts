// Sends the files of a plugin or a skill to the host, from a folder or a zip.
import { FOLDER_BATCH, FOLDER_CHUNK_BYTES, type FolderItem, type FolderRequest } from '@kamin/bridge-contracts/folder-transfer'
import { EXTENSION_LEFT_OUT, EXTENSION_MAX_BYTES, EXTENSION_MAX_FILES } from '@kamin/bridge-contracts/component-limits'
import { zipFiles } from './zip'

/** One file, with its place in the folder. */
export interface ExtensionFile { path: string; data: Blob | Uint8Array<ArrayBuffer> | string }

/** A plugin or a skill as files. `name`: of the folder, when neither the files nor
 *  the archive have one; a plugin or a skill that names itself keeps its own name. */
export type ExtensionFiles =
  /** Also what `<input type="file" webkitdirectory>` gives. */
  | { files: Iterable<File | ExtensionFile>; name?: string }
  | { zip: Blob; name?: string }

/** How much of `total` has arrived at the host. */
export interface InstallProgress { done: number; total: number }

/** What the host would leave out of a plugin, and what systems add on their own. */
const SKIPPED = new Set([...EXTENSION_LEFT_OUT, '__MACOSX', '.DS_Store', 'Thumbs.db', 'desktop.ini'])

interface Member { path: string[]; size: number; read(from: number, to: number): Promise<Uint8Array> }

/** Some archivers write `./skills/x`. The host refuses `..`. */
const parts = (path: string): string[] => path.split('/').filter((part) => part && part !== '.')

function fromFile(file: File | ExtensionFile): Member {
  const [path, data] = 'data' in file ? [file.path, file.data] : [file.webkitRelativePath || file.name, file]
  const blob = data instanceof Blob ? data : new Blob([data])
  return {
    path: parts(path), size: blob.size,
    read: async (from, to) => new Uint8Array(await blob.slice(from, to).arrayBuffer()),
  }
}

async function fromZip(zip: Blob): Promise<Member[]> {
  return (await zipFiles(zip)).map(({ path, size, read }) => {
    let whole: Promise<Uint8Array> | undefined
    return {
      path: parts(path), size,
      async read(from, to) {
        const bytes = await (whole ??= read())
        if (to >= size) whole = undefined
        return bytes.subarray(from, to)
      },
    }
  })
}

function base64(bytes: Uint8Array): string {
  let text = ''
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(text)
}

/** Answers with the id of the folder on the host. */
export async function sendExtension(
  source: ExtensionFiles, send: (request: FolderRequest) => Promise<string>, onProgress?: (progress: InstallProgress) => void,
): Promise<string> {
  const given = 'files' in source ? [...source.files] : []
  const picked = given.some((file) => !('data' in file) && file.webkitRelativePath)
  const members = ('zip' in source ? await fromZip(source.zip) : given.map(fromFile))
    .filter(({ path }) => !path.some((part) => SKIPPED.has(part)))
  if (!members.length) throw new Error('There are no files to install.')
  const archive = 'zip' in source && source.zip instanceof File ? source.zip.name.replace(/\.zip$/i, '') : ''
  const name = source.name || (picked ? members[0]!.path[0] : archive) || 'extension'
  // A picked folder is the first part of every path.
  if (picked) for (const member of members) member.path.shift()

  const total = members.reduce((sum, { size }) => sum + size, 0)
  // Before an archive is unpacked: it says how large it will be.
  const hint = members.some(({ path }) => path.includes('node_modules')) ? ' Remove node_modules if the extension works without it.' : ''
  if (members.length > EXTENSION_MAX_FILES) throw new Error(`There are more than ${EXTENSION_MAX_FILES} files.${hint}`)
  if (total > EXTENSION_MAX_BYTES) throw new Error(`The files are larger than ${EXTENSION_MAX_BYTES / 1024 / 1024} MB together.${hint}`)
  let done = 0
  const id = await send({ op: 'begin', name })
  let items: FolderItem[] = []
  let waiting = 0
  const flush = async () => {
    if (!items.length) return
    await send({ op: 'write', id, items })
    done += waiting
    items = []
    waiting = 0
    onProgress?.({ done, total })
  }
  try {
    for (const { path, size, read } of members) {
      let offset = 0
      do {
        const to = Math.min(size, offset + FOLDER_CHUNK_BYTES)
        if (items.length >= FOLDER_BATCH || waiting + to - offset > FOLDER_CHUNK_BYTES) await flush()
        items.push({ path, offset, data: base64(await read(offset, to)) })
        waiting += to - offset
        offset = to
      } while (offset < size)
    }
    await flush()
    return id
  } catch (error) {
    await send({ op: 'abort', id }).catch(() => {}) // a refused folder is gone already
    throw error
  }
}
