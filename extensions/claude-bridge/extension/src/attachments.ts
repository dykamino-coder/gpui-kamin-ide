import { isBase64 } from '@kamin/bridge-host/base64'
import fs from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'

// Retain the extension without splitting a surrogate pair or exceeding a
// Linux filename's byte limit. Windows also reserves device names and dots.
function attachmentName(name: string): string {
  let safe = String(name || 'attachment').replace(/[/\\\x00-\x1f<>:"|?*]/g, '_').replace(/[. ]+$/, '').slice(-120)
  if (/^[\uDC00-\uDFFF]/.test(safe)) safe = safe.slice(1)
  while (Buffer.byteLength(safe) > 254) safe = safe.slice(safe.codePointAt(0)! > 0xffff ? 2 : 1)
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(safe)) safe = '_' + safe
  return safe || 'attachment'
}

/** Shared by native and browser hosts; callers choose the upload location. */
export async function saveAttachment(base64: string, name: string, root = os.tmpdir(), operationId?: string): Promise<string> {
  if (!isBase64(base64)) {
    throw new Error('Invalid attachment encoding')
  }
  return saveAttachmentBytes(Buffer.from(base64, 'base64'), name, root, operationId)
}

// Only called for paths returned by the native picker. Keep one bounded
// buffer even for archives much larger than the extension host's heap.
export function savePickedFile(source: string, root = os.tmpdir()): Promise<string> {
  return publish(root, attachmentName(path.basename(source)), randomUUID(), async output => {
    const input = await fs.open(source, 'r')
    try {
      const before = await input.stat()
      if (!before.isFile()) throw new Error('Expected a regular file')
      const buffer = Buffer.allocUnsafe(Math.min(before.size, 512 * 1024))
      const hash = createHash('sha256')
      let remaining = before.size
      while (remaining > 0) {
        const { bytesRead } = await input.read(buffer, 0, Math.min(remaining, buffer.length), null)
        if (!bytesRead) throw new Error('Attachment changed during copy')
        const chunk = buffer.subarray(0, bytesRead)
        hash.update(chunk)
        await output.writeFile(chunk)
        remaining -= bytesRead
      }
      const after = await input.stat()
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error('Attachment changed during copy')
      return hash.digest('hex')
    } finally { await input.close() }
  })
}

export async function saveAttachmentBytes(bytes: Buffer, name: string, root = os.tmpdir(), operationId?: string): Promise<string> {
  const filename = attachmentName(name)
  if (operationId !== undefined && !/^[\w-]{1,128}$/.test(operationId)) throw new Error('Invalid attachment operation')
  const digest = createHash('sha256').update(bytes).digest('hex')
  return publish(root, filename, operationId, async handle => {
    await handle.writeFile(bytes)
    return digest
  }, async committed => {
    const record = JSON.parse(await fs.readFile(path.join(committed, 'result.json'), 'utf8'))
    if (record.name !== filename || record.digest !== digest) throw new Error('Attachment operation was already committed with different data')
    const file = path.join(committed, 'payload', filename)
    const info = await fs.lstat(file)
    if (!info.isFile() || info.size !== bytes.length) throw new Error('Saved attachment has changed')
    let offset = 0
    for await (const part of createReadStream(file)) {
      if (!bytes.subarray(offset, offset + part.length).equals(part)) throw new Error('Saved attachment has changed')
      offset += part.length
    }
    if (offset !== bytes.length) throw new Error('Saved attachment has changed')
    return file
  })
}

async function publish(
  root: string, filename: string, operationId: string | undefined,
  write: (handle: FileHandle) => Promise<string>,
  existing?: (directory: string) => Promise<string>,
): Promise<string> {
  await fs.mkdir(root, { recursive: true })
  const committed = operationId === undefined ? undefined : path.join(root, 'bridge-upload-' + createHash('sha256').update(operationId).digest('hex'))
  if (committed && existing) {
    try { return await existing(committed) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  const directory = await fs.mkdtemp(path.join(root, 'bridge-upload-'))
  const file = path.join(directory, 'payload', filename)
  let retained = false
  try {
    await fs.mkdir(path.join(directory, 'payload'))
    const handle = await fs.open(file, 'wx', 0o600)
    let digest: string
    try { digest = await write(handle); await handle.sync() } finally { await handle.close() }
    if (!committed) { retained = true; return file }
    const metadata = await fs.open(path.join(directory, 'result.json'), 'wx', 0o600)
    try { await metadata.writeFile(JSON.stringify({ name: filename, digest })); await metadata.sync() } finally { await metadata.close() }
    try { await fs.rename(directory, committed) } catch (error) {
      // A concurrent delivery may have published the same operation first.
      if (!existing || !['EEXIST', 'ENOTEMPTY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      return await existing(committed)
    }
    return path.join(committed, 'payload', filename)
  } finally {
    if (!retained) await fs.rm(directory, { recursive: true, force: true })
  }
}
