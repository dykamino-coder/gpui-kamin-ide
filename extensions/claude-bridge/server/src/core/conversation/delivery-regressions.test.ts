import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { prepareDelivery, prepareSegmentDelivery } from './prepare-delivery'
import type { ConversationSegment } from './manifest'
import { portableTurns } from './portable-turns'
import { UnifiedLog } from './unified-log'
import type { LogItem } from './log-read'
import { antigravityContinuation } from '../pty/antigravity-journal'
import { codexContinuation } from '../pty/codex-continuation'

const target = { engine: 'codex' as const, nativeId: 'native', settingsDir: '/tmp', model: null }
const source = { engine: 'antigravity' as const, target: 'codex' as const, model: null, conversationId: 'chat' }
const item = (uuid: string, content: unknown, offset = 0): LogItem => ({
  offset,
  end: offset + 100,
  entry: { type: 'user', uuid, engine: 'claude', sessionId: 'foreign', message: { role: 'user', content } } as never,
})
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const engines: AgentEngineId[] = ['claude', 'codex', 'antigravity']
it.each(engines.flatMap((engine) => [0.5, 1, 3].map((ratio) => ({ engine, ratio }))))(
  'bounds verbatim history without consulting the source: $engine × $ratio',
  ({ engine, ratio }) => {
    const capacity = 4000
    const items = Array.from({ length: ratio * 4 }, (_, i) => item(`original-${i}`, `${i}:`.padEnd(1000, 'x'), i * 100))
    const budget = { tokens: 1, capacity, estimate: (value: unknown) => (typeof value === 'string' ? value.length : 0) }
    const origin = { ...source, target: engine }
    const segment = {} as ConversationSegment
    const delivery = prepareSegmentDelivery(segment, { ...target, engine }, items, origin, budget, () => {})
    const loaded = delivery.items.map((i) => i.entry.uuid)
    expect(loaded).toEqual(items.slice(items.length - loaded.length).map((i) => i.entry.uuid))
    expect(
      delivery.items.reduce((n, i) => n + budget.estimate(i.entry.message?.content), budget.estimate(delivery.earlier)),
    ).toBeLessThanOrEqual(capacity)
    expect(items).toHaveLength(ratio * 4)
    if (ratio === 0.5 || ratio === 1) expect(delivery.earlier).toBeUndefined()
    else {
      expect(delivery.earlier).toContain('earlier messages')
      expect(delivery.earlier).toContain('chat')
      expect(delivery.earlier).toContain('project_session_read')
      expect(delivery.items.at(-1)).toBe(items.at(-1))
    }
    expect(
      prepareSegmentDelivery(
        segment,
        { ...target, engine },
        [...items, item('later', 'later', 9999)],
        origin,
        { ...budget, capacity: 1 },
        () => {},
      ),
    ).toEqual(delivery)
  },
)

it('never cuts a tool call away from its result, even across intervening messages', () => {
  const call = item('call', [{ type: 'tool_use', id: 'read', name: 'Read', input: {} }], 0)
  call.entry.type = 'assistant'
  const middle = item('middle', 'middle', 100)
  const result = item('result', [{ type: 'tool_result', tool_use_id: 'read', content: 'found' }], 200)
  const last = item('last', 'last', 300)
  const budget = { tokens: 1, capacity: 1500, estimate: (v: unknown) => (typeof v === 'string' ? v.length : 900) }
  const delivery = prepareDelivery(null, [call, middle, result, last], source, budget)
  expect(delivery.items.map((i) => i.entry.uuid)).toEqual(['last'])
  expect(delivery.earlier).toContain('3 earlier messages')
})

it('bounds Antigravity input above its observed hard request limit', () => {
  const items = Array.from({ length: 12 }, (_, i) => item(`large-${i}`, 'x'.repeat(100_000), i * 100))
  const budget = {
    tokens: 1,
    capacity: 1_048_576 - 20_000,
    estimate: (v: unknown) => (typeof v === 'string' ? v.length : 0),
  }
  const delivery = prepareDelivery(null, items, { ...source, target: 'antigravity' }, budget)
  expect(delivery.items).toHaveLength(10)
  expect(delivery.earlier).toContain('2 earlier messages')
  expect(
    delivery.items.reduce((n, i) => n + budget.estimate(i.entry.message?.content), budget.estimate(delivery.earlier)),
  ).toBeLessThanOrEqual(budget.capacity)
})

it.each(engines.flatMap((from) => engines.map((to) => [from, to] as const)))(
  'delivers every original and every summary across five compactions and retries: %s → %s',
  (from, to) => {
    // Small boundary-class fixture, NOT the 5×500k-token live corpus.
    const items: LogItem[] = []
    const add = (id: string, text: string, extra = {}) => {
      const next = item(id, text, items.length * 100)
      Object.assign(next.entry, { engine: from }, extra)
      items.push(next)
    }
    for (let cycle = 1; cycle <= 5; cycle++) {
      add(`before-${cycle}`, `PRE_COMPACT_${cycle}`)
      add(`boundary-${cycle}`, '', { type: 'system', subtype: 'compact_boundary' })
      add(`summary-${cycle}`, `SUMMARY_${cycle}`, { isCompactSummary: true, isMeta: from === 'antigravity' })
      add(`tail-${cycle}`, `TAIL_${cycle}`)
    }
    const segment = {} as ConversationSegment
    const destination = { ...target, engine: to }
    const origin = { ...source, engine: from, target: to }
    const budget = { tokens: 1, estimate: () => 100 }
    const first = prepareSegmentDelivery(segment, destination, items, origin, budget, () => {})
    expect(portableTurns(first.items, to).map((turn) => turn.content)).toEqual(
      Array.from({ length: 5 }, (_, i) => [
        `PRE_COMPACT_${i + 1}`,
        expect.stringMatching(new RegExp(`compacted its context here.*\\n+SUMMARY_${i + 1}$`)),
        `TAIL_${i + 1}`,
      ]).flat(),
    )
    expect(first.earlier).toBeUndefined()
    expect(items).toHaveLength(20) // The visible/archive history is untouched.
    // A failed write retries its original cut, even if another compact arrives.
    add('boundary-6', '', { type: 'system', subtype: 'compact_boundary' })
    add('summary-6', 'SUMMARY_6', { isCompactSummary: true })
    const retry = prepareSegmentDelivery(segment, destination, items, origin, budget, () => {})
    expect(retry).toEqual(first)
  },
)

it.each(engines.flatMap((from) => engines.map((to) => [from, to] as const)))(
  'keeps pre-compaction tool results intact for %s → %s',
  (from, to) => {
    const call = item('read', [
      { type: 'tool_use', id: 'read-1', name: 'mcp__bridge__Read', input: { file_path: '/x' } },
    ])
    call.entry.type = 'assistant'
    call.entry.message!.role = 'assistant'
    const result = item(
      'result',
      [{ type: 'tool_result', tool_use_id: 'read-1', content: 'ORIGINAL '.repeat(1000) }],
      100,
    )
    const boundary = item('compact', '', 200)
    Object.assign(boundary.entry, {
      type: 'system',
      subtype: 'compact_boundary',
      compactMetadata: { contextExport: 'unavailable' },
    })
    const summary = item('summary', 'A lossy summary', 300)
    summary.entry.isCompactSummary = true
    const history = [call, result, boundary, summary]
    for (const { entry } of history) entry.engine = from
    const delivery = prepareDelivery(
      null,
      history,
      { ...source, engine: from, target: to },
      { tokens: 1, estimate: () => 100 },
    )
    expect(delivery.items).toEqual([call, result, boundary, summary])
    expect(delivery.earlier).toBeUndefined()
    const turns = portableTurns(delivery.items, to)
    expect(JSON.stringify(turns)).toContain('ORIGINAL '.repeat(1000))
    expect(turns.at(-1)).toMatchObject({ meta: true, content: expect.stringContaining('A lossy summary') })
  },
)

it('does not discard history on an incomplete compact without its summary', () => {
  const before = item('before', 'still needed')
  const boundary = item('boundary', '', 100)
  Object.assign(boundary.entry, { type: 'system', subtype: 'compact_boundary' })
  expect(prepareDelivery(null, [before, boundary], source, undefined).items).toEqual([before, boundary])
})

it('does not freeze a delivery cut on any number of service-only switches', () => {
  const segment = {} as ConversationSegment
  for (let n = 0; n < 5; n++) {
    const marker = item(`switch-${n}`, '', n * 100)
    marker.entry.type = 'system'
    prepareSegmentDelivery(segment, target, [marker], source, undefined, () => {})
    expect(segment.syncDelivery).toBeFalsy()
  }
  const next = item('unique-word', 'FALCON', 500)
  expect(prepareSegmentDelivery(segment, target, [next], source, undefined, () => {}).items).toEqual([next])
})

it('gives distinct, retry-stable identities to successive summary-only deliveries', () => {
  const keys = ['first summary', 'second summary'].map(
    (earlier) => portableTurns([], 'antigravity', { earlier })[0]!.key,
  )
  expect(new Set(keys).size).toBe(2)
  expect(portableTurns([], 'antigravity', { earlier: 'first summary' })[0]!.key).toBe(keys[0])
})

it.each([256 * 1024, 4 * 1024 * 1024])('keeps %i image bytes out of the text compaction budget', (size) => {
  const image = {
    type: 'image',
    source: { type: 'base64', media_type: 'image/png', data: Buffer.alloc(size, 123).toString('base64') },
  }
  const input = item('image', [image])
  const delivery = prepareDelivery(null, [input], source, antigravityContinuation.budget)
  expect(delivery.items).toHaveLength(1)
  expect(delivery.items[0]!.entry.uuid).toBe('image')
  expect(delivery.items[0]!.entry.message!.content).toEqual([image])
  expect(delivery.earlier).toBeUndefined()
})

it('makes background delivery available through the Codex driver property', () => {
  expect(codexContinuation.sync).toBeTypeOf('function')
})

it('keeps one shown fragment when the CLI writes it late, including after restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-late-native-'))
  dirs.push(dir)
  const file = path.join(dir, 'log.jsonl')
  const entry = (uuid: string, text: string, interruptedByUser = false) =>
    ({
      type: 'assistant',
      uuid,
      sessionId: 'native',
      interruptedByUser,
      ...(interruptedByUser ? { bridgeRecovery: { shownText: text } } : {}),
      message: { id: 'provider-message', role: 'assistant', content: [{ type: 'text', text }] },
    }) as never
  new UnifiedLog(file).append([entry('recovered', 'shown partial', true)])
  new UnifiedLog(file).append([entry('native-late', 'shown partial')])
  const entries = fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  expect(
    entries
      .flatMap((e) => e.message.content)
      .map((b) => b.text)
      .join(''),
  ).toBe('shown partial')
})

it('deduplicates late native chunks across restarts and repeated pump delivery', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-late-chunks-'))
  dirs.push(dir)
  const file = path.join(dir, 'log.jsonl')
  const row = (uuid: string, text: string, recovery = false) =>
    ({
      type: 'assistant',
      uuid,
      sessionId: 'native',
      ...(recovery ? { bridgeRecovery: { shownText: text } } : {}),
      message: { id: 'one-message', role: 'assistant', content: [{ type: 'text', text }] },
    }) as never
  new UnifiedLog(file).append([row('recovery', 'first second', true)])
  new UnifiedLog(file).append([row('chunk-1', 'first ')])
  new UnifiedLog(file).append([row('chunk-1', 'first '), row('chunk-2', 'second and more')])
  const entries = fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  expect(
    entries
      .flatMap((e) => e.message.content)
      .map((b) => b.text)
      .join(''),
  ).toBe('first second and more')
})
