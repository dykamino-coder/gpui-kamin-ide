// The live rows kept while a view reads an archived segment: a bounded suffix
// in arrival order (webview/src/signals/jsonl.ts holds one per tab).
import { expect, it } from 'vitest'
import { PendingHistory } from '../session/pending-history.js'

const rec = (uuid: string, ord: number) => ({ type: 'user', uuid, _ord: ord })

it('keeps a bounded suffix in arrival order across wraps and oversized batches', () => {
  const pending = new PendingHistory<ReturnType<typeof rec>>(3)
  const rows = Array.from({ length: 10 }, (_, i) => rec(String(i), i))
  expect(pending.append(rows.slice(0, 3))).toBe(false)
  expect(pending.append(rows.slice(3, 5))).toBe(true)
  expect(pending.ordered()).toEqual(rows.slice(2, 5))
  expect(pending.append(rows.slice(5))).toBe(true)
  expect(pending.ordered()).toEqual(rows.slice(-3))
})