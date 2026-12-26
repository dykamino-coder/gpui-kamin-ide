import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isBase64 } from './base64'
import { moveFolder } from './move-folder'
import { FOLDER_BATCH, FOLDER_CHUNK_BYTES, type FolderRequest } from '@kamin/bridge-contracts/folder-transfer'

function segment(name: string): string {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[/\\\x00-\x1f]/.test(name) ||
      (process.platform === 'win32' && (/[<>:"|?*]|[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name))))
    throw new Error('Invalid folder attachment name')
  return name
}

interface Upload {
  staging: string
  root: string
  directory: string
  busy: boolean
  timer?: NodeJS.Timeout
  last?: { file: string; size: number }
  files: number
  bytes: number
}

export interface FolderLimits {
  /** Files and folders. */
  maxFiles: number
  maxBytes: number
}

// A host-issued handle is the only authority to write. The caller never supplies
// an absolute destination. A draft receives the directory only after finish.
// `base`: where the folders lie. A browser does not tell which files are programs,
// so with `scripts` one that starts with `#!` can be run.
export function folderReceiver(storage: string, { base = path.join(storage, 'chat-folders'), limits, scripts = false }: { base?: string; limits?: FolderLimits; scripts?: boolean } = {}) {
  const pending = new Map<string, Upload>()
  async function discard(id: string, upload: Upload) {
    pending.delete(id)
    clearTimeout(upload.timer)
    await fs.rm(upload.staging, { recursive: true, force: true })
  }
  function idle(id: string, upload: Upload) {
    upload.busy = false
    upload.timer = setTimeout(() => { void discard(id, upload).catch(() => {}) }, 120_000)
    upload.timer.unref()
  }
  return async (request: FolderRequest): Promise<string> => {
    if (request.op === 'begin') {
      const name = segment(request.name)
      const id = randomUUID()
      await fs.mkdir(base, { recursive: true, mode: 0o700 })
      const staging = await fs.mkdtemp(path.join(base, '.pending-'))
      const root = path.join(staging, name)
      const upload = { staging, root, directory: root, busy: true, files: 0, bytes: 0 }
      try { await fs.mkdir(upload.root) } catch (error) { await discard(id, upload); throw error }
      pending.set(id, upload)
      idle(id, upload)
      return id
    }
    const { id } = request
    const upload = pending.get(id)
    if (!upload || upload.busy) throw new Error('Folder upload expired or in progress')
    clearTimeout(upload.timer)
    upload.busy = true
    try {
      if (request.op === 'abort') { await discard(id, upload); return '' }
      if (request.op === 'finish') {
        const target = path.join(base, id)
        await moveFolder(upload.staging, target)
        pending.delete(id)
        return path.join(target, path.basename(upload.root))
      }
      if (request.op !== 'write' || !Array.isArray(request.items) || request.items.length > FOLDER_BATCH)
        throw new Error('Invalid folder batch')
      // Siblings arrive together, often across batches. Keep just one parent.
      const ensureDirectory = async (directory: string) => {
        await fs.mkdir(directory, { recursive: true })
        upload.directory = directory
      }
      let remaining = FOLDER_CHUNK_BYTES
      for (const item of request.items) {
        if (!Array.isArray(item.path) || !item.path.length || item.path.length > 512)
          throw new Error('Invalid folder path')
        const file = path.join(upload.root, ...item.path.map(segment))
        if (!item.offset && ++upload.files > (limits?.maxFiles ?? Infinity)) throw new Error(`The folder has more than ${limits!.maxFiles} files.`)
        if (item.data === undefined) {
          if (file !== upload.directory) await ensureDirectory(file)
          continue
        }
        if (!isBase64(item.data, Math.ceil(remaining / 3) * 4)) throw new Error('Invalid folder data')
        const bytes = Buffer.from(item.data, 'base64')
        remaining -= bytes.length
        if (remaining < 0) throw new Error('Folder batch is too large')
        upload.bytes += bytes.length
        if (upload.bytes > (limits?.maxBytes ?? Infinity)) throw new Error(`The folder is larger than ${Math.round(limits!.maxBytes / 1024 / 1024)} MB.`)
        const offset = item.offset ?? 0
        if (offset !== 0) {
          if (upload.last?.file !== file || upload.last.size !== offset) throw new Error('Unexpected folder chunk')
          await fs.appendFile(file, bytes)
        } else {
          const directory = path.dirname(file)
          if (directory !== upload.directory) await ensureDirectory(directory)
          await fs.writeFile(file, bytes, { flag: 'wx', mode: scripts && bytes[0] === 0x23 && bytes[1] === 0x21 ? 0o700 : 0o600 })
        }
        upload.last = { file, size: offset + bytes.length }
      }
      idle(id, upload)
      return id
    } catch (error) {
      await discard(id, upload)
      throw error
    }
  }
}
