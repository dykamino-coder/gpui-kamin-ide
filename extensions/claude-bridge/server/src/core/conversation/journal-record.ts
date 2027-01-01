import fs from 'node:fs'
import { isUtf8 } from 'node:buffer'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { isRecord } from '@kamin/bridge-contracts/is-record'

// A missing newline does not by itself mean the last record is incomplete.
export function finalRecord(bytes: Buffer): JsonlEntry | null {
  if (!isUtf8(bytes)) return null
  try {
    const row = JSON.parse(bytes.toString('utf8')) as JsonlEntry
    return isRecord(row) ? row : null
  } catch {
    return null
  }
}

// Inspect the handle we actually append to. A rename or deletion must not
// turn the check into a read of one file followed by a write to another.
export function appendRecordTo(fd: number, record: object): number {
  const size = fs.fstatSync(fd).size
  const last = Buffer.allocUnsafe(1)
  if (size && fs.readSync(fd, last, 0, 1, size - 1) !== 1) throw new Error('Journal changed before append')
  const prefix = size && last[0] !== 10 ? '\n' : ''
  const line = prefix + JSON.stringify(record) + '\n'
  fs.writeFileSync(fd, line)
  return Buffer.byteLength(line)
}

export function appendRecord(file: string, record: object): number {
  const fd = fs.openSync(file, 'a+', 0o600)
  try {
    return appendRecordTo(fd, record)
  } finally {
    fs.closeSync(fd)
  }
}
