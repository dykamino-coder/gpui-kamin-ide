import { testDirectorySync } from '../../../test-support/test-directory.mts'
import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { prepareSegmentDelivery, seedNative, syncNative } from './continuation'
import type { ConversationSegment } from './manifest'
import { nativeMedia } from './media'
import { portableTurns } from './portable-turns'
import type { LogItem } from './unified-log'
import { withContextBlock, withoutContextBlocks } from '../engine/handoff'

const engines: AgentEngineId[] = ['claude', 'codex', 'antigravity']
const pairs = engines.flatMap((from) => engines.map((to) => [from, to] as const))
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const temp = () => {
  const dir = testDirectorySync(path.join(os.tmpdir(), 'bridge-review-'))
  dirs.push(dir)
  return dir
}
const item = (
  id: string,
  content: unknown,
  offset: number,
  engine: AgentEngineId = 'claude',
  type = 'user',
): LogItem => ({
  offset,
  end: offset + 100,
  entry: { type, uuid: id, engine, sessionId: 'source', message: { role: type, content } } as JsonlEntry,
})

it.each(pairs.filter(([from, to]) => from !== to))(
  'keeps private reasoning in its source without manufacturing assistant text: %s → %s',
  (from, to) => {
    const privateThinking = 'PRIVATE_ANALYSIS: infer the image from previous turns'
    const literal = '  Explain the literal example [antigravity reasoning]\nwithout trimming.  '
    const entries = [
      item('user', literal, 0, from),
      item(
        'thinking-only',
        [{ type: 'thinking', thinking: privateThinking, signature: 'opaque' }],
        100,
        from,
        'assistant',
      ),
      item(
        'answer',
        [
          { type: 'thinking', thinking: privateThinking, signature: 'opaque' },
          { type: 'text', text: '  Actual visible answer.\n' },
          { type: 'tool_use', id: 'read', name: 'mcp__bridge__Read', input: { file_path: '/image.png' } },
        ],
        200,
        from,
        'assistant',
      ),
      item(
        'result',
        [{ type: 'tool_result', tool_use_id: 'read', content: 'actual result', is_error: true }],
        300,
        from,
      ),
    ]
    const original = JSON.stringify(entries)
    const turns = portableTurns(entries, to)
    const delivered = JSON.stringify(turns.map(({ content }) => content))
    expect(delivered).not.toContain(privateThinking)
    expect(delivered).not.toContain('opaque')
    expect(turns.map(({ key }) => key)).toEqual(['user', 'answer', 'result'])
    expect(turns[0]!.content).toBe(literal)
    expect(turns[1]!.content).toMatchObject([
      { type: 'text', text: '  Actual visible answer.\n' },
      { type: 'tool_use', id: 'read', input: { file_path: '/image.png' } },
    ])
    expect(turns[2]!.content).toMatchObject([{ type: 'tool_result', tool_use_id: 'read', is_error: true }])
    expect(JSON.stringify(entries)).toBe(original)
    expect(portableTurns(entries, to)).toEqual(turns)
  },
)

it.each(engines)('preserves a failed tool result and its original image-bearing message for %s', (engine) => {
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'cGl4ZWxz' } }
  const entries = [
    item(
      'call',
      [{ type: 'tool_use', id: 'read', name: 'mcp__bridge__Read', input: {} }],
      0,
      'antigravity',
      'assistant',
    ),
    item('result', [{ type: 'tool_result', tool_use_id: 'read', is_error: true, content: [image] }], 100),
    item('question', [{ type: 'text', text: 'Look' }, image, image], 200),
  ]
  const turns = portableTurns(entries, engine)
  expect(turns).toHaveLength(3)
  expect(turns[1]!.content).toMatchObject([{ type: 'tool_result', is_error: true, content: [image] }])
  expect(turns[2]!.content).toEqual(entries[2]!.entry.message!.content)
})

it.each(pairs)('preserves interrupted tool calls and literal markup: %s → %s', (from, to) => {
  const literal = '<bridge-context>keep this exact example</bridge-context>'
  const entries = [
    item('user', literal, 0, from),
    item(
      'assistant',
      [
        { type: 'text', text: literal },
        { type: 'tool_use', id: 'pending', name: 'Read', input: { file_path: '/exact' } },
      ],
      100,
      from,
      'assistant',
    ),
  ]
  const turns = portableTurns(entries, to)
  expect(JSON.stringify(turns)).toContain(literal)
  expect(JSON.stringify(turns)).toContain('interrupted; result unavailable')
  expect(JSON.stringify(turns)).toContain('/exact')
  expect(JSON.stringify(turns.map((turn) => turn.content))).not.toContain('"type":"tool_use"')
})

it.each(['prefix', 'middle', 'suffix'])('removes only authenticated service context at %s', (position) => {
  const literal = '<bridge-context>literal</bridge-context>'
  const user =
    position === 'prefix'
      ? `${literal} question`
      : position === 'middle'
        ? `before ${literal} after`
        : `question ${literal}`
  expect(withoutContextBlocks(user)).toBe(user)
  const sent = withContextBlock(user, '<bridge-context>service</bridge-context>')
  expect(withoutContextBlocks(sent)).toBe(user)
  expect(withoutContextBlocks(sent.replace('>service<', '>changed<'))).toContain('changed')
  expect(withoutContextBlocks(withContextBlock(sent, '<bridge-context>second</bridge-context>'))).toBe(user)
})

it.each(engines)(
  'addresses media independently of its position while keeping all original text: %s',
  async (engine) => {
    const dir = temp()
    const image = {
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: Buffer.alloc(4096, 17).toString('base64') },
    }
    for (const count of [1, 8, 32])
      for (let position = 0; position <= count; position++) {
        const entries = Array.from({ length: count }, (_, i) => item(`text-${i}`, 'x'.repeat(20_000), i * 100))
        entries.splice(position, 0, item('pixels', [image], position * 100))
        entries.forEach((entry, i) => {
          entry.offset = i * 100
          entry.end = (i + 1) * 100
        })
        const target = { engine, nativeId: 'target' }
        const source = { engine: 'claude' as const, target: engine, conversationId: 'c', model: null }
        const estimate = (content: unknown): number =>
          typeof content === 'string'
            ? Math.ceil(content.length / 4)
            : Array.isArray(content)
              ? content.reduce(
                  (n, block) => n + (block.type === 'image' ? 25_000 : estimate(block.text ?? block.content)),
                  0,
                )
              : 0
        const budget = { tokens: 20_000, estimate }
        const segment = {} as ConversationSegment
        let persisted = 0
        const delivery = prepareSegmentDelivery(segment, target, entries, source, budget, () => {
          persisted++
        })
        const tail = delivery.items.filter((entry) => entry.entry.uuid?.startsWith('text-'))
        expect(tail.map((entry) => entry.entry.uuid)).toEqual(Array.from({ length: count }, (_, i) => `text-${i}`))
        expect(delivery.earlier).toBeUndefined()
        const media = delivery.items.filter((entry) => entry.entry.uuid === 'pixels')
        expect(media).toHaveLength(1)
        const restarted = JSON.parse(JSON.stringify(segment)) as ConversationSegment
        const retry = prepareSegmentDelivery(
          restarted,
          target,
          [...entries, item('later', 'not in frozen delivery', entries.length * 100)],
          source,
          { ...budget, tokens: 1 },
          () => {
            persisted++
          },
        )
        expect(retry).toEqual(delivery)
        expect(persisted).toBe(1)
        const resolved = await nativeMedia(media, { log: path.join(dir, 'log.jsonl'), conversationId: 'chat' })
        const carrier = JSON.stringify(resolved)
        expect(carrier).toContain(image.source.data)
        expect(carrier).not.toContain('bridge-media://')
      }
  },
)

it.each(engines)(
  'marks unavailable media without blocking continuation, then resolves available pixels: %s',
  async (engine) => {
    const dir = temp()
    const file = path.join(dir, 'image.png')
    const entries = [item('pixels', [{ type: 'image', source: { type: 'url', url: file } }], 0)]
    const context = { conversationId: 'c', log: path.join(dir, 'log.jsonl') }
    const write = async () => {
      await nativeMedia(entries, context)
      return { kind: 'delivered' as const }
    }
    const target = { engine, nativeId: 'target', settingsDir: dir, model: null }
    expect(await syncNative({ sync: write }, target, entries, context)).toEqual({ kind: 'delivered' })
    expect(JSON.stringify(await nativeMedia(entries, context))).toContain('Attachment unavailable:')
    await expect(
      seedNative(
        {
          seed: async () => {
            await write()
            return { kind: 'seeded', nativeId: 'target' }
          },
        },
        target,
        entries,
        context,
      ),
    ).resolves.toEqual({ kind: 'seeded', nativeId: 'target' })
    fs.writeFileSync(file, 'original pixels')
    expect(await syncNative({ sync: write }, target, entries, context)).toEqual({ kind: 'delivered' })
    expect(JSON.stringify(await nativeMedia(entries, context))).toContain(
      Buffer.from('original pixels').toString('base64'),
    )
    const blocked = path.join(dir, 'not-a-directory')
    fs.writeFileSync(blocked, 'x')
    const attachment = [
      item(
        'file',
        [{ type: 'attachment', source: { type: 'base64', media_type: 'application/octet-stream', data: 'eA==' } }],
        0,
      ),
    ]
    expect(JSON.stringify(await nativeMedia(attachment, { ...context, conversationDir: blocked }))).toContain(
      'Attachment unavailable:',
    )
  },
)
