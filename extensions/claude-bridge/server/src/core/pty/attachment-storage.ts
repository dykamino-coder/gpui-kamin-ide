import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { AttachmentKind } from '@kamin/bridge-submissions'
import { warnLog } from '../logging'
import { uploadDirectory, uploadRoots } from './session-uploads'

const directory = (root: string) => path.join(uploadDirectory(root), 'rows')
type DisplayReceipt = AttachmentKind[] | 'maintenance'
const pending = new Map<string, { receipt: DisplayReceipt; done: Promise<void> }>()

function decode(raw: string): DisplayReceipt | undefined {
  try {
    const kinds: unknown = JSON.parse(raw)
    if (kinds === 'maintenance') return kinds
    if (Array.isArray(kinds) && kinds.length <= 64 && kinds.every((k) => k === 'file' || k === 'folder')) return kinds
  } catch {
    // Ignore a torn receipt without skipping the rest of the archive.
  }
}

async function publish(root: string, file: string, receipt: DisplayReceipt) {
  for (const dir of [uploadDirectory(root), directory(root)]) {
    await fsp.mkdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
    if (!(await fsp.lstat(dir)).isDirectory()) throw new Error('Invalid upload directory')
  }
  const temporary = path.join(directory(root), randomUUID() + '.tmp')
  try {
    await fsp.writeFile(temporary, JSON.stringify(receipt), { mode: 0o600, flag: 'wx' })
    await fsp.rename(temporary, file)
  } finally {
    await fsp.rm(temporary, { force: true })
  }
}

/** Visible immediately. Only in-flight publications hold the receipt in RAM. */
export function saveRowReceipt(root: string, name: string, receipt: DisplayReceipt) {
  const file = path.join(directory(root), name)
  if (pending.has(file)) return
  const done = publish(root, file, receipt)
    .catch(() => warnLog('Could not save the row display receipt'))
    .finally(() => pending.delete(file))
  pending.set(file, { receipt, done })
}

export async function flushRowReceipts(root: string) {
  const dir = directory(root)
  await Promise.all([...pending].filter(([file]) => path.dirname(file) === dir).map(([, p]) => p.done))
}

/** Snapshot the roots once for a batch. Missing or damaged receipts leave
 * the message readable as it was written. */
export function receiptReader(root: string) {
  const dirs = uploadRoots(root).map(directory)
  return (name: string) => {
    for (const dir of dirs) {
      const file = path.join(dir, name)
      const writing = pending.get(file)
      if (writing) return writing.receipt
      try {
        const info = fs.lstatSync(file, { throwIfNoEntry: false })
        if (!info?.isFile() || info.size > 1024) continue
        const kinds = decode(fs.readFileSync(file, 'utf8'))
        if (kinds) return kinds
      } catch {
        // A shared chat may still have the original segment's copy.
      }
    }
  }
}

/** Archive only the display receipts. The archive owns the same lifetime
 * as the transcript. No file paths, payloads or temporary files travel. */
export async function copyRowReceipts(roots: readonly string[], target: string) {
  try {
    let existing: Set<string> | undefined
    for (const root of roots) {
      await flushRowReceipts(root)
      const dir = directory(root)
      if (!(await fsp.lstat(uploadDirectory(root)).catch(() => null))?.isDirectory()) continue
      if (!(await fsp.lstat(dir).catch(() => null))?.isDirectory()) continue
      existing ??= new Set(await fsp.readdir(directory(target)).catch(() => []))
      for await (const child of await fsp.opendir(dir)) {
        if (!child.isFile() || !/^(chips|quiet)-[0-9a-f]{64}$/.test(child.name) || existing.has(child.name)) continue
        const source = path.join(dir, child.name)
        if ((await fsp.lstat(source)).size > 1024) continue
        const kinds = decode(await fsp.readFile(source, 'utf8'))
        if (!kinds) continue
        await publish(target, path.join(directory(target), child.name), kinds)
        existing.add(child.name)
      }
    }
  } catch {
    warnLog('Could not copy row display receipts')
  }
}
