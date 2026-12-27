import { expect, it } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { HandoffSource } from '../engine/handoff-source'
import { engineDescriptor } from '../engine/engines'
import type { DeliveryBudget } from './continuation'
import { isTurnEntry } from './turn-entries'
import { HistoryWindow } from './history-window'
import {
  buildSwitchEntry,
  formatSwitchCompact,
  isSwitchEntry,
  updateTrackedAgent,
  type AgentIdentity,
} from './switch-record'
import type { LogItem } from './log-read'

/** The rule with the whole history at hand: what the window has to give too. */
function wholeHistoryAtOnce(
  items: readonly LogItem[],
  source: HandoffSource,
  budget: DeliveryBudget | undefined,
): { items: LogItem[]; earlier?: string } {
  const capacity = budget?.capacity
  if (capacity === undefined || !budget) return { items: [...items] }
  const costs = items.map(({ entry }) => (isTurnEntry(entry) ? budget.estimate(entry.message?.content) : 0))
  let cost = costs.reduce((a, b) => a + b, 0)
  if (cost <= capacity) return { items: [...items] }
  const calls = new Map<string, number>()
  const intervals: Array<[number, number]> = []
  items.forEach(({ entry }, i) => {
    if (!isTurnEntry(entry) || !Array.isArray(entry.message?.content)) return
    for (const block of entry.message.content) {
      if (block.type === 'tool_use' && block.id) calls.set(block.id, i)
      if (block.type === 'tool_result') {
        const start = calls.get(block.tool_use_id)
        if (start !== undefined) intervals.push([start, i])
      }
    }
  })
  const edges = new Int32Array(items.length + 2)
  for (const [from, to] of intervals) {
    edges[from + 1] = edges[from + 1]! + 1
    edges[to + 1] = edges[to + 1]! - 1
  }
  let omitted = 0
  let crossing = 0
  let first: string | undefined
  let last: string | undefined
  const omittedSwitches: string[] = []
  let tracked: AgentIdentity | null = null
  const total = items.filter(({ entry }) => isTurnEntry(entry)).length
  const tool = engineDescriptor(source.target ?? source.engine).mcpTool.name
  for (let cut = 1; cut <= items.length; cut++) {
    cost -= costs[cut - 1]!
    const entry = items[cut - 1]!.entry
    if (isSwitchEntry(entry)) {
      omittedSwitches.push(formatSwitchCompact(entry, tracked))
    } else if (isTurnEntry(entry)) {
      omitted++
      if (entry.timestamp) {
        first ??= entry.timestamp
        last = entry.timestamp
      }
    }
    tracked = updateTrackedAgent(tracked, entry)
    crossing += edges[cut]!
    if (crossing) continue
    const loaded = total - omitted
    const switchesNote = omittedSwitches.length ? ` Earlier switches: ${omittedSwitches.join('; ')}.` : ''
    const earlier =
      `[Bridge history boundary: ${loaded} messages loaded verbatim; ${omitted} earlier messages ` +
      `(${first ?? 'date unavailable'} — ${last ?? 'date unavailable'}) are not loaded. They remain in conversation ${source.conversationId}. ` +
      `Read them with ${tool('project_session_read')} (session_id: "${source.conversationId}", from_index: 0); ` +
      `use ${tool('project_session_outline')} to locate other ranges.${switchesNote} This is a history boundary, not a user request.]`
    if (cost + budget.estimate(earlier) <= capacity || cut === items.length) {
      return { items: items.slice(cut), earlier }
    }
  }
  return { items: [] }
}

const source: HandoffSource = { conversationId: 'chat', engine: 'claude', model: null, target: 'codex' }
const budget = (capacity: number): DeliveryBudget => ({
  tokens: 0,
  capacity,
  estimate: (content) => Math.ceil(JSON.stringify(content ?? '').length / 4),
})

/** A history of messages, tool calls answered some rows later, switches and service rows. */
function history(random: () => number, rows: number): LogItem[] {
  const waiting: string[] = []
  return Array.from({ length: rows }, (_, i) => {
    const kind = random()
    const text = 'x'.repeat(Math.floor(random() ** 4 * 4000))
    let entry: object
    if (kind < 0.25 && waiting.length) {
      const id = waiting.splice(Math.floor(random() * waiting.length), 1)[0]!
      entry = {
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] },
      }
    } else if (kind < 0.5) {
      waiting.push(`call-${i}`)
      const block = { type: 'tool_use', id: `call-${i}`, name: 'Read', input: { text } }
      entry = { type: 'assistant', message: { id: `m${i}`, role: 'assistant', content: [block] } }
    } else if (kind < 0.54) {
      entry = buildSwitchEntry({
        from: { engine: 'claude', model: `a${i}` },
        to: { engine: 'codex', model: `b${i}`, label: 'B' },
        sessionId: 'chat',
      })
    } else if (kind < 0.6) entry = { type: 'system', subtype: 'note', content: text }
    else entry = { type: 'user', message: { role: 'user', content: text } }
    const timestamp = random() < 0.8 ? { timestamp: `2026-12-24T00:00:${i}` } : {}
    return { entry: { uuid: `row-${i}`, ...timestamp, ...entry } as unknown as JsonlEntry, offset: i, end: i + 1 }
  })
}

it('keeps exactly what the whole history gives, whatever the window and the open calls', () => {
  let seed = 7
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  let cut = 0
  for (let round = 0; round < 400; round++) {
    const items = history(random, 1 + Math.floor(random() * 120))
    const limits = budget(200 + Math.floor(random() * 12_000))
    const window = new HistoryWindow(source, limits)
    for (const item of items) window.push(item)
    const kept = window.finish()
    expect(kept).toEqual(wholeHistoryAtOnce(items, source, limits))
    if (kept.earlier) cut++
  }
  expect(cut).toBeGreaterThan(100)
  expect(cut).toBeLessThan(400)
})

it('holds no more of a long history than twice the window', () => {
  const window = new HistoryWindow(source, budget(1000))
  let most = 0
  for (let i = 0; i < 5000; i++) {
    const entry = { type: 'user', uuid: `${i}`, message: { role: 'user', content: 'x'.repeat(396) } }
    window.push({ entry: entry as unknown as JsonlEntry, offset: i, end: i + 1 })
    most = Math.max(most, (window as unknown as { items: unknown[] }).items.length)
  }
  expect(most).toBeLessThanOrEqual(21)
})
