import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { prepareDelivery } from './prepare-delivery'
import { nativeMedia, type AttachmentReader } from './media'
import { rememberAttachments } from './submission-attachments'
import { portableTurns } from './portable-turns'
import type { LogItem } from './log-read'
import { claudeContinuation } from '../pty/claude-journal'
import { codexContinuation } from '../pty/codex-continuation'
import { antigravityContinuation } from '../pty/antigravity-journal'

const drivers = { claude: claudeContinuation, codex: codexContinuation, antigravity: antigravityContinuation }
const source = { engine: 'claude' as const, target: 'codex' as const, model: null, conversationId: 'chat' }
const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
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
  return nativeMedia(items, { log: path.join(dir, 'log.jsonl'), conversationId: 'chat' })
}

const directions = Object.keys(drivers).flatMap((from) =>
  Object.keys(drivers)
    .filter((to) => from !== to)
    .map((to) => [from, to] as const),
)
it.each(directions)('maps uploaded pixels for %s → %s independently of their source envelope', async (from, to) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-upload-transfer-'))
  dirs.push(dir)
  const file = '/workspace/.bridge-uploads/upload-17/pasted-image.png'
  const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(400 * 1024, 17)])
  let reads = 0
  const read: AttachmentReader = async (requested) => {
    expect(requested).toBe(file)
    reads++
    return { type: 'base64', media_type: 'application/octet-stream', data: bytes.toString('base64') }
  }
  const original = `Keep whitespace.  \n${file}\n`
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  for (const uuid of ['upload-0', 'upload-1'])
    rememberAttachments(from, 'foreign', uuid, [{ path: file, name: 'pasted-image.png', ext: 'png' }])
  const shapes = [
    original,
    [{ type: 'text', text: original }],
    [
      {
        type: 'attachment',
        source: { type: 'base64', media_type: 'application/octet-stream', data: bytes.toString('base64') },
      },
    ],
    [{ type: 'image', source: { type: 'url', url: file } }],
    [
      {
        type: 'tool_result',
        tool_use_id: 'read',
        is_error: true,
        content: [
          {
            type: 'attachment',
            source: { type: 'base64', media_type: 'application/octet-stream', data: bytes.toString('base64') },
          },
        ],
      },
    ],
  ]
  for (const [n, content] of shapes.entries()) {
    const item = row(`upload-${n}`, 'user', content)
    item.entry.engine = from as never
    const resolved = await nativeMedia([item], {
      log: path.join(dir, 'log'),
      conversationId: 'chat',
      readAttachment: read,
    })
    const turns = portableTurns(resolved, to as keyof typeof drivers)
    expect(JSON.stringify(turns)).toContain('"type":"image"')
    expect(JSON.stringify(turns)).toContain(bytes.toString('base64'))
    expect(JSON.stringify(turns)).toContain('image/png')
    if (n < 2) expect((resolved[0]!.entry.message!.content as unknown[])[0]).toEqual({ type: 'text', text: original })
    if (n === 4)
      expect(resolved[0]!.entry.message!.content).toMatchObject([
        { type: 'tool_result', tool_use_id: 'read', is_error: true },
      ])
  }
  // Two different submissions and a native URL cannot share a snapshot by path.
  expect(reads).toBe(3)
  // A stopped source and a repeated delivery still have the exact original bytes.
  const repeated = row('upload-1', 'user', original)
  repeated.entry.engine = from as never
  expect(
    JSON.stringify(await nativeMedia([repeated], { log: path.join(dir, 'log'), conversationId: 'chat' })),
  ).toContain(bytes.toString('base64'))
})

it.each(directions)('does not invent attachments from user/tool path text for %s → %s', async (from, to) => {
  const read = vi.fn<AttachmentReader>()
  const example = '/workspace/.bridge-uploads/example/not-a-file.png'
  for (const content of [
    example,
    [{ type: 'text', text: example }],
    [{ type: 'tool_result', tool_use_id: 'example', content: example, is_error: true }],
  ]) {
    const items = [row('example', 'user', content)]
    items[0]!.entry.engine = from as never
    const resolved = await nativeMedia(items, { log: '', conversationId: 'chat', readAttachment: read })
    expect(resolved).toEqual(items)
    expect(JSON.stringify(portableTurns(resolved, to as keyof typeof drivers))).toContain(example)
  }
  expect(read).not.toHaveBeenCalled()
})

it.each(directions)('marks unavailable structural attachments and continues for %s → %s', async (_from, to) => {
  const resolved = await nativeMedia(
    [row('missing', 'user', [{ type: 'image', source: { type: 'url', url: '/missing/original.png' } }])],
    {
      log: '',
      conversationId: 'chat',
      readAttachment: async () => {
        throw new Error('original is unavailable')
      },
    },
  )
  expect(JSON.stringify(portableTurns(resolved, to as keyof typeof drivers))).toContain('Attachment unavailable:')
})

it.each(directions)('retains every foreign tool failure for %s → %s', async (from, to) => {
  const items = [
    row('call', 'assistant', [{ type: 'tool_use', id: 'native', name: 'arbitrary_tool', input: {} }]),
    row('result', 'user', [{ type: 'tool_result', tool_use_id: 'native', content: 'ENOENT', is_error: true }]),
  ]
  for (const item of items) item.entry.engine = from as never
  expect(JSON.stringify(portableTurns(items, to as keyof typeof drivers))).toContain('ERROR')
})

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

it('resolves Windows workspace uploads on a Linux journal host without treating assistant prose as an upload', async () => {
  const file = 'C:\\work\\.bridge-uploads\\upload-17\\pasted-image.png'
  const read = vi.fn(async () => ({
    type: 'base64' as const,
    media_type: 'application/octet-stream',
    data: Buffer.from('89504e470d0a1a0a', 'hex').toString('base64'),
  }))
  const content = `Look.\n${file}\n`
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-windows-upload-'))
  dirs.push(dir)
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  rememberAttachments('claude', 'foreign', 'upload', [{ path: file, name: 'pasted-image.png', ext: 'png' }])
  const result = await nativeMedia([row('upload', 'user', content), row('quote', 'assistant', content)], {
    log: '',
    conversationId: 'chat',
    readAttachment: read,
  })
  expect(read).toHaveBeenCalledExactlyOnceWith(file)
  expect(result[0]!.entry.message!.content).toMatchObject([
    { type: 'text', text: content },
    { type: 'image', source: { media_type: 'image/png' } },
  ])
  expect(result[1]!.entry.message!.content).toBe(content)
})
