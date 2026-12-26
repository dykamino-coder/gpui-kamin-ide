// Run in a fresh process with the server's tsx; report OS high-water RSS.
import { performance } from 'node:perf_hooks'
import { confirmedReceiptIds, matchReceiptsToTranscript } from '@kamin/bridge-submissions'
import { pendingSubmissionRows } from '../src/signals/submission-rows.js'
import type { Submission } from '../src/signals/submissions.js'
import type { JsonlEntryData } from '../src/types/jsonl.js'

const entries: JsonlEntryData[] = []
let bytes = 0
for (let index = 0; index < 30_000; index++) {
  const content = Buffer.from(`${index} ${'history paragraph '.repeat(500)}`).toString()
  bytes += Buffer.byteLength(content)
  entries.push({ type: 'user', uuid: `row-${index}`, _ord: index, message: { content } } as JsonlEntryData)
}
entries.push({ type: 'user', uuid: 'answer', _ord: 30_000, message: { content: 'pending prompt' } } as JsonlEntryData)
const item = { id: 'pending', text: 'pending prompt', state: 'uncertain', engine: 'codex',
  afterOrd: 0, timestamp: '2026-12-15T10:00:00Z', originatedHere: true } as Submission
const before = process.memoryUsage().rss
const start = performance.now()
const matches = matchReceiptsToTranscript([item], entries, new Set(), 'view')
const waiting = [{ ...item, uuid: 'answer' }]
const confirmed = confirmedReceiptIds(entries, waiting)
const missing = new Set(waiting.filter(entry => !confirmed.has(entry.id)))
const visible = pendingSubmissionRows(entries, [{ ...item, state: 'read' }])
console.log(JSON.stringify({ bytes, rows: entries.length, ms: +(performance.now() - start).toFixed(2),
  baselineRssMiB: +(before / 1048576).toFixed(2), peakRssMiB: +(process.resourceUsage().maxRSS / 1024).toFixed(2),
  matches: matches.length, missing: missing?.size, visible: visible.length }))
