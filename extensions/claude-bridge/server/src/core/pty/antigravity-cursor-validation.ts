import type { PendingCall } from './antigravity-step-entries'
import { validChildren, type Cursor } from './antigravity-cursor'
import { isRecord } from '@kamin/bridge-contracts/is-record'

const isCall = (c: unknown): c is PendingCall =>
  isRecord(c) &&
  typeof c.id === 'string' &&
  Number.isSafeInteger(c.after) &&
  (c.k === undefined || Number.isSafeInteger(c.k))

export function checkedCursor(saved: unknown): Cursor {
  if (
    !isRecord(saved) ||
    !Number.isSafeInteger(saved.input) ||
    !Number.isSafeInteger(saved.output) ||
    Number(saved.input) < 0 ||
    Number(saved.output) < 0 ||
    !(saved.parent === null || typeof saved.parent === 'string') ||
    !(saved.retryMedia === undefined || typeof saved.retryMedia === 'boolean') ||
    !validChildren(saved.children) ||
    !validChildren(saved.finishedImages) ||
    !(saved.calls === undefined || (Array.isArray(saved.calls) && saved.calls.every(isCall))) ||
    !(saved.gaps === undefined || (Array.isArray(saved.gaps) && saved.gaps.every(Number.isSafeInteger))) ||
    !(saved.branch === undefined || Number.isSafeInteger(saved.branch)) ||
    !(saved.rewindUntil === undefined || (Number.isSafeInteger(saved.rewindUntil) && Number(saved.rewindUntil) >= 0)) ||
    !(saved.seal === undefined || typeof saved.seal === 'string')
  )
    throw new Error('Invalid cursor')
  return saved as Cursor
}
