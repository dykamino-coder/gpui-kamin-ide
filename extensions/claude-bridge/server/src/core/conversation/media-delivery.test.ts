import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { prepareDelivery } from './continuation'
import { nativeMedia } from './media'
import { portableTurns } from './portable-turns'
import type { LogItem } from './unified-log'
import { claudeContinuation } from '../pty/claude-journal'
import { codexContinuation } from '../pty/codex-continuation'
import { antigravityContinuation } from '../pty/antigravity-journal'

const drivers = { claude: claudeContinuation, codex: codexContinuation, antigravity: antigravityContinuation }
const source = { engine: 'claude' as const, target: 'codex' as const, model: null, conversationId: 'chat' }
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const image = (bytes: number) => ({
  type: 'image',
  source: { type: 'base64', media_type: 'image/png', data: Buffer.alloc(bytes, 17).toString('base64') },
})
const row = (uuid: string, type: 'user' | 'assistant', content: unknown, offset = 0): LogItem => ({
  offset,
  end: offset + 100,
  entry: { uuid, type, engine: 'claude', sessionId: 'foreign', message: { role: type, content } } as never,
})
const native = async (items: LogItem[]) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-media-budget-'))
  dirs.push(dir)
  return nativeMedia(items, path.join(dir, 'log.jsonl'), dir)
}

it.each(Object.keys(drivers) as Array<keyof typeof drivers>)(
  'retains an image inside its tool result for %s',
  async (engine) => {
    const items = [
      row('call', 'assistant', [
        { type: 'tool_use', id: 'read-1', name: 'mcp__bridge__Read', input: { file_path: 'screen.png' } },
      ]),
      row('result', 'user', [{ type: 'tool_result', tool_use_id: 'read-1', content: [image(400 * 1024)] }], 100),
    ]
    const delivery = prepareDelivery(null, items, { ...source, target: engine }, drivers[engine].budget)
    const turns = portableTurns(await native(delivery.items), engine)
    const result = turns
      .flatMap((turn) => (typeof turn.content === 'string' ? [] : turn.content))
      .find((block) => block.type === 'tool_result')
    expect(result).toMatchObject({ type: 'tool_result', tool_use_id: 'read-1', content: [{ type: 'image' }] })
  },
)

it.each(Object.keys(drivers) as Array<keyof typeof drivers>)(
  'delivers an ordinary 400 KiB screenshot as an image to %s',
  async (engine) => {
    const delivery = prepareDelivery(
      null,
      [row('screen', 'user', [image(400 * 1024)])],
      { ...source, target: engine },
      drivers[engine].budget,
    )
    const resolved = await native(delivery.items)
    expect(resolved[0]!.entry.message!.content).toMatchObject([{ type: 'image' }])
  },
)

it('delivers every original image after text exceeding the target window', async () => {
  const budget = codexContinuation.budget!
  const input = [
    row('old', 'user', 'O'.repeat(500_000)),
    row('text', 'assistant', 'T'.repeat(80_000), 100),
    ...Array.from({ length: 60 }, (_, n) => row(`image-${n}`, 'user', [image(32 * 1024)], 200 + n * 100)),
  ]
  const delivery = prepareDelivery(null, input, source, budget)
  const resolved = await native(delivery.items)
  expect(resolved.slice(0, 2).map((item) => item.entry.message?.content)).toEqual(
    input.slice(0, 2).map((item) => item.entry.message?.content),
  )
  expect(delivery.earlier).toBeUndefined()
  expect(
    resolved.slice(2).every((item) => JSON.stringify(item.entry.message?.content).includes('"type":"image"')),
  ).toBe(true)
  expect(resolved.some((item) => JSON.stringify(item.entry.message?.content).includes('bridge-media://'))).toBe(false)
  expect(await native(delivery.items)).toEqual(resolved)
})

it('keeps native image blocks even when the target must compact their text itself', async () => {
  const delivery = prepareDelivery(null, [row('screen', 'user', [image(400 * 1024)])], source, {
    ...codexContinuation.budget!,
    tokens: 100,
  })
  expect(JSON.stringify(await native(delivery.items))).toContain('"type":"image"')
  expect(JSON.stringify(await native(delivery.items))).not.toContain('bridge-media://')
  expect(delivery.earlier).toBeUndefined()
})
