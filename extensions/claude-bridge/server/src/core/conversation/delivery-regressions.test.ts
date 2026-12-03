import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { prepareDelivery, prepareSegmentDelivery } from './continuation'
import type { ConversationSegment } from './manifest'
import { portableTurns } from './portable-turns'
import { UnifiedLog, type LogItem } from './unified-log'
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
  expect(delivery.items).toEqual([input])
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
