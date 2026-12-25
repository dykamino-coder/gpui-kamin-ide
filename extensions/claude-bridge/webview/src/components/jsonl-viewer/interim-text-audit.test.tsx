// @vitest-environment jsdom
// Opt-in local audit: no private path or transcript content is stored here.
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { expect, it } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { SYNTHETIC_USER_TEXTS } from '@kamin/bridge-client/transcript'
import type { JsonlEntryData } from '../../types/jsonl'
import { groupChatSegment } from './prepare-jsonl-entries'
import { separateThinkingRows } from './thinking-rows'
import { foldTurnSteps } from './turn-steps'
import { JsonlEntry } from './JsonlEntry'
import { setTurnStepsMode } from '../../signals/turn-steps'

// A progress note comes from a different block type. Keep the exact prose
// count and independently compare notes using the original per-message rows.
function texts(entries: JsonlEntryData[], projected = false): string[] {
  const tools = new Set<string>()
  const reasoned = new Set<string>()
  const prose = new Set<string>()
  if (!projected) for (const entry of entries) {
    const id = entry.message?.id
    const blocks = entry.message?.content
    if (!id || entry.type !== 'assistant' || entry.isSidechain || !Array.isArray(blocks)) continue
    if (blocks.some(b => b.type === 'tool_use')) tools.add(id)
    if (blocks.some(b => b.type === 'text' && b.text?.trim())) prose.add(id)
  }
  return entries.flatMap(entry => {
    if (entry.type !== 'assistant' || entry.isSidechain) return []
    const content = entry.message?.content
    if (typeof content === 'string') return content.trim() ? [content] : []
    if (!Array.isArray(content)) return []
    const id = entry.message?.id
    const calls = id ? tools.has(id) && !prose.has(id)
      : content.some(b => b.type === 'tool_use') && !content.some(b => b.type === 'text' && b.text?.trim())
    const second = !!id && reasoned.has(id)
    if (id && content.some(b => b.type === 'thinking')) reasoned.add(id)
    const note = !projected && (!entry.engine || entry.engine === 'claude') && (entry.thinkingDisplay === 'updates' ||
      (entry.thinkingDisplay === 'summarized' && calls && (second || (entry.thinkingDurationMs ?? Infinity) < 200)))
    return content.flatMap(b => {
      if (b.type === 'text' && b.text?.trim()) return [(b.progressSummary === undefined ? 'text:' : 'note:') + b.text]
      return note && b.type === 'thinking' && b.thinking?.trim() ? ['note:' + b.thinking] : []
    })
  })
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

it.skipIf(!process.env.BRIDGE_TRANSCRIPT_AUDIT)('preserves all main-transcript assistant text in top-level folded rows', async () => {
  const started = performance.now()
  const entries: JsonlEntryData[] = []
  let lines = 0
  for await (const line of createInterface({ input: createReadStream(process.env.BRIDGE_TRANSCRIPT_AUDIT!), crlfDelay: Infinity })) {
    lines++
    if (line.trim()) entries.push(JSON.parse(line))
  }
  const parsed = performance.now()
  // Slash commands can add silent CLI acknowledgements to the raw journal.
  // Only exclude known, synthetic replies. Audit every real model's text.
  const raw = texts(entries)
  const source = texts(entries.filter(entry => {
    if (entry.message?.model !== '<synthetic>') return true
    const blocks = texts([entry])
    return !blocks.length || !blocks.every(value => value.startsWith('text:') && SYNTHETIC_USER_TEXTS.has(value.slice(5).trim()))
  }))
  const rows = foldTurnSteps(separateThinkingRows(groupChatSegment(entries)), { working: false }).rows
  const projected = performance.now()
  const visible = texts(rows, true)
  const sourceCounts = new Map<string, number>()
  const visibleCounts = new Map<string, number>()
  for (const value of source) { const key = digest(value); sourceCounts.set(key, (sourceCounts.get(key) ?? 0) + 1) }
  for (const value of visible) { const key = digest(value); visibleCounts.set(key, (visibleCounts.get(key) ?? 0) + 1) }
  let missing = 0
  for (const [key, count] of sourceCounts) missing += Math.max(0, count - (visibleCounts.get(key) ?? 0))
  const root = document.createElement('div')
  setTurnStepsMode('folded')
  const mounted = performance.now()
  act(() => render(<>{rows.slice(-12).map(entry => <JsonlEntry key={entry.uuid} entry={entry} />)}</>, root))
  const domMs = performance.now() - mounted
  act(() => render(null, root))
  console.log(JSON.stringify({ lines, serviceBlocks: raw.length - source.length, assistantTextBlocks: source.length, notes: source.filter(s => s.startsWith('note:')).length, visibleTextRows: visible.length,
    missing, extra: visible.length - source.length, parseMs: Math.round(parsed - started),
    projectionMs: Math.round(projected - parsed), firstDomMs: Math.round(domMs),
    heapMiB: Math.round(process.memoryUsage().heapUsed / 1048576), rssMiB: Math.round(process.memoryUsage().rss / 1048576) }))
  // Only aggregate counts enter failure output; never print private text.
  expect(missing).toBe(0)
  expect(visible.length).toBe(source.length)
}, 120000)
