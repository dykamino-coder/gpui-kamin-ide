// Tool use counts per session dedupe repeats (a reconnect re-sends the recent
// tail) without holding every tool_use id the session ever produced: the ids
// remembered are a bounded window of the most recent ones. A replay from the
// start resets the tab, so nothing older than the window comes back.
import { beforeEach, expect, it } from 'vitest'
import {
  TOOL_USAGE_SEEN_MAX, acceptToolUsage, recordToolUsage, resetToolUsage, toolUsageForTab, toolUsageScope, toolUsageSeenCount,
} from './tool-usage'

const use = (id: string, name = 'Read') => ({
  type: 'assistant', uuid: `r-${id}`, timestamp: '2026-12-09T00:00:00Z',
  message: { content: [{ type: 'tool_use', id, name }] },
})
const count = (tabId: string) => toolUsageForTab(tabId).reduce((sum, t) => sum + t.count, 0)

beforeEach(() => resetToolUsage('t'))

it('counts each tool use once across repeats', () => {
  recordToolUsage('t', [use('a'), use('b')])
  recordToolUsage('t', [use('b'), use('c')])
  expect(count('t')).toBe(3)
})

it('remembers a bounded window of ids and still dedupes a repeat of the recent tail', () => {
  const all = Array.from({ length: TOOL_USAGE_SEEN_MAX + 50 }, (_, i) => use(`id-${i}`))
  recordToolUsage('t', all)
  expect(toolUsageSeenCount('t')).toBeLessThanOrEqual(TOOL_USAGE_SEEN_MAX)
  recordToolUsage('t', all.slice(-100))
  expect(count('t')).toBe(TOOL_USAGE_SEEN_MAX + 50)
  // The first 50 IDs have left the window. Reintroducing id-0 evicts id-50.
  recordToolUsage('t', [use('id-0'), use('id-0'), use('id-51'), use('id-50')])
  expect(count('t')).toBe(TOOL_USAGE_SEEN_MAX + 52)
  expect(toolUsageSeenCount('t')).toBe(TOOL_USAGE_SEEN_MAX)
})

// Live 1.0.167 (F27): a failed Read showed in the expanded card, but the Tools
// panel counted it as an ordinary call. Every engine reaches the page as the
// same tool_use / tool_result entries, so one count serves all three.
const result = (id: string, isError: boolean) => ({
  type: 'user', uuid: `u-${id}`, timestamp: '2026-12-09T00:00:01Z',
  message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: 'x' }] },
})

it('counts failed calls per tool, once, whichever batch brings the result', () => {
  recordToolUsage('t', [use('a'), result('a', true), use('b'), result('b', false)])
  recordToolUsage('t', [result('a', true)])
  recordToolUsage('t', [result('c', true)])
  recordToolUsage('t', [use('c', 'Bash')])
  const byName = new Map(toolUsageForTab('t').map(u => [u.name, u]))
  expect(byName.get('Read')).toMatchObject({ count: 2, failed: 1 })
  expect(byName.get('Bash')).toMatchObject({ count: 1, failed: 1 })
})

// The host answers for a chat before its first message with an empty list.
// A server that never sends totals would leave the calls made after it unseen.
it('counts rows that follow an empty snapshot until a fuller one replaces them', () => {
  acceptToolUsage('t', [])
  expect(toolUsageScope('t')).toBe('complete')
  recordToolUsage('t', [use('a'), use('b')])
  expect(count('t')).toBe(2)
  acceptToolUsage('t', [{ name: 'Read', count: 3, failed: 0, lastTs: '2026-12-09T00:00:02Z' }])
  expect(count('t')).toBe(3)
  recordToolUsage('t', [use('c')])
  expect(count('t')).toBe(3)
})

it('keeps the rows after an empty snapshot when the server is too old to send totals', () => {
  acceptToolUsage('t', [])
  recordToolUsage('t', [use('a')])
  acceptToolUsage('t', undefined)
  expect(toolUsageScope('t')).toBe('window')
  expect(count('t')).toBe(1)
})

it('takes an empty snapshot over rows counted before it', () => {
  recordToolUsage('t', [use('a')])
  acceptToolUsage('t', [])
  expect(count('t')).toBe(0)
})
