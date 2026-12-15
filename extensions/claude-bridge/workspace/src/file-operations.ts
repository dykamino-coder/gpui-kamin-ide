import { withPathAccess, withRenameAccess } from '../../server/src/shared/file-access.js'
import { READ_FLAGS, readAtMost, sameRevision, writeRange } from '../../server/src/shared/bounded-file.js'
import { constants, stat as statEntry } from 'node:fs'
import { mkdir, open, opendir, rename, stat } from 'node:fs/promises'
import { resolve } from 'node:path'

export const FILE_INVOKES = Object.freeze([
  'file-viewer:read', 'file-viewer:read-binary', 'file-viewer:write',
  'file-tree:list-dir', 'file-tree:rename', 'file-tree:create-dir',
] as const)

// Leave room for base64/JSON inside the transport's 16 MiB frame limit.
export const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_DIRECTORY_ENTRIES = 10_000

export function fileText(bytes: Buffer): string {
  const text = bytes.toString('utf8')
  // UTF-8 decoding replaces invalid input with U+FFFD. The worst case is
  // six JSON bytes per input byte. Avoid building a second, escaped string.
  const limit = 12 * 1024 * 1024
  if (bytes.length * 6 + 2 <= limit) return text
  let remaining = limit - 2 - Buffer.byteLength(text)
  if (remaining >= 0 && /["\\\x00-\x1f]/.test(text)) {
    for (let i = 0; i < text.length && remaining >= 0; i++) {
      const c = text.charCodeAt(i)
      if (c === 34 || c === 92) remaining--
      else if (c < 32) remaining -= (c >= 8 && c <= 13 && c !== 11) ? 1 : 5
    }
  }
  if (remaining < 0) throw new Error('Text exceeds file viewer encoded frame limit')
  return text
}

export function filePath(root: string, value: unknown): string {
  if (typeof value !== 'string' || !value || value.includes('\0') || value.length > 32_768) {
    throw new Error('Expected a nonempty container file path')
  }
  // The container is the machine boundary. Absolute paths remain absolute;
  // relative paths resolve against the configured workspace, never host cwd.
  return resolve(root, value)
}

function metadata(value: { mtimeMs: number; size: number }) {
  return { mtimeMs: value.mtimeMs, size: value.size }
}

export function readContainerFile(path: string) {
  return withPathAccess(path, 'read', () => readUnlocked(path))
}

async function readUnlocked(path: string) {
  // NONBLOCK prevents a user-selected FIFO from holding a browser request open.
  const handle = await open(path, READ_FLAGS)
  try {
    const before = await handle.stat()
    if (!before.isFile()) throw new Error('File viewer requires a regular file')
    if (before.size > MAX_FILE_BYTES) throw new Error('File exceeds 8 MiB viewer limit')
    // One extra byte detects growth without allocating a second file-sized
    // buffer. Short reads are legal, so keep going until EOF or that byte.
    const bytes = await readAtMost(handle, before.size + 1)
    const size = bytes.length
    if (size > MAX_FILE_BYTES) throw new Error('File exceeds 8 MiB viewer limit')
    const after = await handle.stat()
    if (!sameRevision(before, after) || size !== after.size) {
      throw new Error('File changed while reading; retry the read')
    }
    return { bytes, mtimeMs: after.mtimeMs, size }
  } finally { await handle.close() }
}

function checkedSnapshot(value: unknown) {
  const snapshot = value as { content: string; size: number; mtimeMs: number }
  if (!snapshot || typeof snapshot.content !== 'string' || !Number.isFinite(snapshot.mtimeMs) ||
    snapshot.size > MAX_FILE_BYTES || Buffer.byteLength(snapshot.content) !== snapshot.size) {
    throw new Error('Expected a fileViewerRead snapshot')
  }
  return snapshot
}

export async function invokeFile(root: string, channel: string, args: unknown[], onMutation?: (path: string) => void): Promise<unknown> {
  const count = channel === 'file-viewer:write' || channel === 'file-tree:rename' ? 2 : 1
  const guarded = channel === 'file-viewer:write' && args.length === 3
  if (!guarded && args.length !== count) throw new Error(`Expected ${count} file arguments`)
  const path = filePath(root, args[0])
  if (channel === 'file-viewer:read' || channel === 'file-viewer:read-binary') {
    const { bytes, ...info } = await readContainerFile(path)
    return channel === 'file-viewer:read' ? { content: fileText(bytes), ...info }
      : { base64: bytes.toString('base64'), ...info }
  }
  if (channel === 'file-viewer:write') {
    const content = args[1]
    if (typeof content !== 'string') throw new Error('Expected file content as text')
    if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw new Error('File exceeds 8 MiB viewer limit')
    const expected = guarded ? checkedSnapshot(args[2]) : undefined
    return withPathAccess(path, 'write', async () => {
      const flags = expected ? constants.O_RDWR : constants.O_WRONLY | constants.O_CREAT
      const handle = await open(path, flags | constants.O_NONBLOCK, 0o666)
      try {
        const before = await handle.stat()
        if (!before.isFile()) throw new Error('File viewer requires a regular file')
        if (expected && (before.size !== expected.size || before.mtimeMs !== expected.mtimeMs ||
          !(await readAtMost(handle, before.size)).equals(Buffer.from(expected.content)))) {
          throw new Error('File changed since read')
        }
        const bytes = Buffer.from(content)
        if (!sameRevision(before, await stat(path))) throw new Error('File changed before write')
        try { await writeRange(handle, before.size, { bytes, offset: 0, size: bytes.length }) }
        finally { onMutation?.(path) }
        return metadata(await handle.stat())
      } finally { await handle.close() }
    })
  }
  if (channel === 'file-tree:rename') {
    const destination = filePath(root, args[1])
    return withRenameAccess(path, destination, async () => {
      await rename(path, destination)
      onMutation?.(path)
      onMutation?.(destination)
      return metadata(await stat(destination))
    })
  }
  if (channel === 'file-tree:create-dir') {
    // One level only, like write and rename: a missing parent is an error, so
    // a mistyped path cannot create a tree. An existing directory is a result,
    // not an error; anything else at the path keeps the EEXIST error.
    let created = true
    try { await mkdir(path) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (!(await stat(path).catch(() => undefined))?.isDirectory()) throw error
      created = false
    }
    return { created, path, mtimeMs: (await stat(path)).mtimeMs }
  }
  if (channel !== 'file-tree:list-dir') throw new Error('Unsupported file operation')
  const entries = []
  let scanned = 0
  // Bound both outstanding stats and work queued behind a slow filesystem.
  const batch: string[] = []
  const directory = await opendir(path, { bufferSize: 256 })
  for await (const entry of directory) {
    if (++scanned > MAX_DIRECTORY_ENTRIES) throw new Error('Directory exceeds 10000 entries')
    batch.push(entry.name)
    if (batch.length === 64) {
      entries.push(...await listBatch(path, batch))
      batch.length = 0
    }
  }
  if (batch.length) entries.push(...await listBatch(path, batch))
  return entries.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name))
}

interface DirectoryEntry { name: string; path: string; isDir: boolean; size: number; mtimeMs: number }

function listBatch(root: string, names: string[]): Promise<DirectoryEntry[]> {
  return new Promise((done, fail) => {
    let pending = names.length
    // Keep input order for names that collate equally. Resolve only after
    // all callbacks settle, even if one path is removed during enumeration.
    const rows: Array<DirectoryEntry | undefined> = new Array(pending)
    let failure: Error | undefined
    names.forEach((name, index) => {
      const path = resolve(root, name)
      statEntry(path, (error, info) => {
        if (!error) rows[index] = { name, path, isDir: info.isDirectory(), ...metadata(info) }
        else if (error.code !== 'ENOENT') failure ??= error
        if (--pending) return
        if (failure) fail(failure)
        else done(rows.filter((row): row is DirectoryEntry => row !== undefined))
      })
    })
  })
}
