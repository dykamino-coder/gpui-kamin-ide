// Antigravity quotas on the shared engine card say what agy did not report,
// as Claude's and ChatGPT's do, and never guess a scope (board item ag-13).
import { expect, it } from 'vitest'
import { antigravitySnapshot } from './account-snapshot'
import type { AgyBucket } from '../pty/antigravity-usage'

const at = '2026-12-09T10:00:00.000Z'
const bucket = (group: string, window: string, remaining = 0.5): AgyBucket => ({
  id: `${group}-${window}`,
  group,
  groupModels: [],
  label: window,
  description: '',
  window,
  remaining,
  resetsAt: null,
})

it('names a window a group was read without, per group agy reported', () => {
  const snapshot = antigravitySnapshot({
    at,
    buckets: [
      bucket('Gemini Models', '5h'),
      bucket('Gemini Models', 'weekly'),
      bucket('Claude and GPT models', 'weekly'),
    ],
  })
  expect(snapshot.windows).toHaveLength(3)
  expect(snapshot.notReported).toEqual([
    {
      id: 'Claude and GPT models:5h',
      label: '5-hour limit',
      cli: 'Antigravity CLI',
      detail: 'Claude and GPT models: CLI did not report a 5-hour window',
    },
  ])
})

it('says the scope of a bucket without its group is not given instead of all models', () => {
  const snapshot = antigravitySnapshot({ at, buckets: [bucket('', '5h'), bucket('', 'weekly')] })
  expect(snapshot.windows.map((window) => window.scope)).toEqual(['Scope not specified', 'Scope not specified'])
  expect(snapshot.notReported).toBeUndefined()
})

it('reports nothing as missing before the first read', () => {
  expect(antigravitySnapshot(undefined)).toMatchObject({ windows: [], observedAt: null })
  expect(antigravitySnapshot(undefined).notReported).toBeUndefined()
})
