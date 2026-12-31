import fs from 'node:fs'
import path from 'node:path'
import { enqueueState, jsonChunks, replaceFile } from '../state-writer'
import { isRecord } from '@kamin/bridge-contracts/is-record'

/** Only a missing file allows starting from empty settings. Never include
 * parser excerpts from a private file in a renderer error. */
export function readJsonObject(file: string): Record<string, any> {
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
  return parseObject(file, raw)
}

function parseObject(file: string, raw: string): Record<string, any> {
  try {
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
    if (isRecord(parsed)) return parsed
  } catch { /* report only the file name below */ }
  throw new Error('Expected a JSON object in ' + path.basename(file))
}

/** Keep a linked settings file linked. Order the read, comparison and rename
 * together so two windows answering the same review cannot both succeed. */
export function changeJsonAtomic(file: string, edit: (data: Record<string, any>) => boolean | Promise<boolean>) {
  return write(file, async () => {
    const raw = await fs.promises.readFile(file, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error
      return '{}'
    })
    const data = parseObject(file, raw)
    return await edit(data) ? data : undefined
  })
}

export function writeJsonAtomic(file: string, value: unknown) {
  const snapshot = structuredClone(value)
  return write(file, async () => snapshot)
}

function write(file: string, snapshot: () => Promise<unknown>) {
  return enqueueState(file, async () => {
    const link = await fs.promises.lstat(file).catch(error => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    const target = link?.isSymbolicLink() ? await fs.promises.realpath(file) : file
    const commit = async () => {
      const data = await snapshot()
      if (data !== undefined) await replaceFile(target, jsonChunks(data, true))
    }
    if (target === file) await commit()
    else await enqueueState(target, commit)
  })
}
