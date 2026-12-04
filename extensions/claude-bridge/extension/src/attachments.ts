import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'

/** Shared by native and browser hosts; callers choose the upload location. */
export async function saveAttachment(base64: string, name: string, root = os.tmpdir(), operationId?: string): Promise<string> {
  if (typeof base64 !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)) {
    throw new Error('Invalid attachment encoding')
  }
  const safe = String(name || 'attachment').replace(/[/\\\x00-\x1f<>:"|?*]/g, '_').slice(-120)
  if (operationId !== undefined && !/^[\w-]{1,128}$/.test(operationId)) throw new Error('Invalid attachment operation')
  await fs.mkdir(root, { recursive: true })
  const bytes = Buffer.from(base64, 'base64')
  const digest = createHash('sha256').update(bytes).digest('hex')
  const committed = operationId === undefined ? undefined : path.join(root, 'bridge-upload-' + createHash('sha256').update(operationId).digest('hex'))
  const filename = safe === '.' || safe === '..' ? 'attachment' : safe
  async function existing(): Promise<string> {
    const record = JSON.parse(await fs.readFile(path.join(committed!, 'result.json'), 'utf8'))
    if (record.name !== filename || record.digest !== digest) throw new Error('Attachment operation was already committed with different data')
    return path.join(committed!, 'payload', filename)
  }
  if (committed) {
    try { return await existing() } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  const directory = await fs.mkdtemp(path.join(root, 'bridge-upload-'))
  await fs.mkdir(path.join(directory, 'payload'))
  const file = path.join(directory, 'payload', filename)
  let retained = false
  try {
    const handle = await fs.open(file, 'wx', 0o600)
    try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
    if (!committed) { retained = true; return file }
    const metadata = await fs.open(path.join(directory, 'result.json'), 'wx', 0o600)
    try { await metadata.writeFile(JSON.stringify({ name: filename, digest })); await metadata.sync() } finally { await metadata.close() }
    try { await fs.rename(directory, committed) } catch (error) {
      // A concurrent delivery may have published the same operation first.
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      return await existing()
    }
    return path.join(committed, 'payload', filename)
  } finally {
    if (!retained) await fs.rm(directory, { recursive: true, force: true })
  }
}
