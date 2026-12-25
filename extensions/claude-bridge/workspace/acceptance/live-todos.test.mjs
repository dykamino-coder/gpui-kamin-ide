import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyObservation } from './live-todos.mjs'

const sample = { pending: 1, completed: 1, matched: true, expected: true, pendingMs: 30,
  durationMs: 0, entryMs: 55, visibleMs: 61 }

test('reports numeric durations only and accepts sub-millisecond operations', () => {
  assert.deepEqual(verifyObservation({ ...sample, input: 'private' }, true),
    { requestToPendingMs: 30, clientAndDeliveryMs: 0, requestToVisibleMs: 61, entryToVisibleMs: 6 })
  assert.deepEqual(verifyObservation(sample, false), { requestToPendingMs: 30, clientAndDeliveryMs: 0 })
})

test('a stale row, duplicate requests or unpaired activity cannot prove recovery', () => {
  for (const bad of [{ matched: false }, { expected: false }, { completed: 2 }, { pending: 0 },
    { pendingMs: NaN }, { durationMs: -1 }, { visibleMs: undefined }, { entryMs: NaN }]) {
    assert.throws(() => verifyObservation({ ...sample, ...bad }, true), /TODO_/)
  }
})
