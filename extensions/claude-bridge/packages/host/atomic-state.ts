import { enqueueState, replaceFile } from './state-writer.js'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export function syncDirectory(directory: string): void {
  if (process.platform === 'win32' || !fs.existsSync(directory)) return
  const fd = fs.openSync(directory, 'r')
  try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
}

/** The caller creates the directory and publishes the revision only on success. */
export function replaceState(file: string, data: string): void {
  const temp = file + '.' + randomUUID() + '.tmp'
  const fd = fs.openSync(temp, 'wx', 0o600)
  try {
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    fs.renameSync(temp, file)
  } catch (error) {
    fs.rmSync(temp, { force: true })
    throw error
  }
  syncDirectory(path.dirname(file))
}

export function replaceStateAsync(file: string, data: string, check?: () => void) {
  return enqueueState(file, async () => {
    check?.()
    await replaceFile(file, data)
  })
}
