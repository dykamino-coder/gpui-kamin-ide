import { testDirectorySync } from '../../../test-support/test-directory.mts'
import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { mediaData, nativeMedia, readMedia } from './media'
import { mediaPage, saveMedia } from './media-sidecar'
import { portableTurns } from './portable-turns'
import { rememberAttachments } from './submission-attachments'
import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'
import type { LogItem } from './unified-log'
import { AntigravityTranscript } from '../pty/antigravity-transcript'

const dirs: string[] = []
const temp = () => {
  const dir = testDirectorySync(path.join(os.tmpdir(), 'bridge-media-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const engines = ['claude', 'codex', 'antigravity'] as const
const item = (engine: (typeof engines)[number], blocks: ContentBlock[]): LogItem => ({
  offset: 0,
  end: 100,
  entry: { type: 'user', uuid: 'media', engine, sessionId: 'native', message: { role: 'user', content: blocks } },
})
it('checks absent upload directories once per owner and notices a later upload on the next transfer', async () => {
  const root = temp()
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  const file = path.join(root, 'uploaded.png')
  const entries = Array.from({ length: 80 }, (_, index) =>
    item('codex', [{ type: 'text', text: `line ${index} ${file}` }]),
  )
  const readAttachment = vi.fn(async (_file: string) => ({
    type: 'base64' as const,
    media_type: 'image/png',
    data: 'iVBORw0KGgo=',
  }))
  const context = { conversationId: 'shared', log: '', readAttachment }
  const stats = vi.spyOn(fs, 'statSync')
  const plain = await nativeMedia(entries, context)
  expect(stats.mock.calls.filter(([name]) => String(name).includes('submission-attachments'))).toHaveLength(2)
  expect(plain.every((entry, i) => entry === entries[i])).toBe(true)
  expect(readAttachment).not.toHaveBeenCalled()
  rememberAttachments('codex', 'shared', `line 7 ${file}`, [file])
  rememberAttachments('codex', 'native', `line 8 ${file}`, [file])
  rememberAttachments('claude', 'native', `line 9 ${file}`, [file])
  const loaded = await nativeMedia(entries, context)
  expect(readAttachment.mock.calls).toEqual([[file], [file]])
  expect(loaded[7]!.entry.message!.content).toMatchObject([{ type: 'text' }, { type: 'image' }])
  expect(loaded[8]!.entry.message!.content).toMatchObject([{ type: 'text' }, { type: 'image' }])
  expect(loaded[9]).toBe(entries[9])
  expect(entries[7]!.entry.message!.content).toHaveLength(1)
})

it.each(['remote', 'inline', 'base64', 'file'] as const)(
  'identifies image bytes, ignoring a wrong %s MIME',
  async (kind) => {
    const bytes = Buffer.from('89504e470d0a1a0a00000000', 'hex')
    const data = bytes.toString('base64')
    const file = path.join(temp(), 'no-extension')
    fs.writeFileSync(file, bytes)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } })),
    )
    const source =
      kind === 'base64'
        ? { type: 'base64' as const, media_type: 'image/jpeg', data }
        : {
            type: 'url' as const,
            url:
              kind === 'remote'
                ? 'https://example.test/picture'
                : kind === 'file'
                  ? file
                  : `data:image/jpeg;base64,${data}`,
          }
    expect(await mediaData({ type: 'image', source })).toEqual({ type: 'base64', media_type: 'image/png', data })
  },
)
for (const source of engines)
  for (const target of engines)
    it.each([' \n  literal text\t\n ', ' \n\t '])(`${source} to ${target} preserves literal whitespace: %j`, (text) => {
      for (const content of [text, [{ type: 'text' as const, text }]]) {
        const input = item(source, [])
        input.entry.message!.content = content
        const turns = portableTurns([input], target)
        expect(turns).toHaveLength(1)
        expect(turns[0]!.content).toBe(text)
      }
    })
for (const source of engines)
  for (const target of engines) {
    it.each([256 * 1024, 4 * 1024 * 1024])(
      `${source} to ${target} retains %i tool-result image bytes`,
      async (size) => {
        const data = Buffer.alloc(size, 123).toString('base64')
        const input = item(source, [
          {
            type: 'tool_result',
            tool_use_id: 'unmapped',
            content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }],
          },
        ])
        const dir = temp()
        const prepared = await nativeMedia([input], { log: path.join(dir, 'log'), conversationId: 'chat' })
        const output = JSON.stringify(portableTurns(prepared, target))
        expect(output.includes(data)).toBe(true)
        expect(output.includes('[image]')).toBe(false)
      },
    )
  }
it.each(['application/pdf', 'image/png'])('reads every original byte of a large %s sidecar', async (mime) => {
  const dir = temp(),
    bytes = Buffer.alloc(6 * 1024 * 1024 + 3, 197)
  const input = item('antigravity', [
    {
      type: mime.startsWith('image/') ? 'image' : 'attachment',
      source: { type: 'base64', media_type: mime, data: bytes.toString('base64') },
    },
  ])
  const prepared = await nativeMedia([input], { log: path.join(dir, 'log'), conversationId: 'chat' })
  if (mime.startsWith('image/')) {
    expect(prepared[0]!.entry.message!.content).toMatchObject([
      { type: 'image', source: { data: bytes.toString('base64') } },
    ])
    return
  }
  const uri = JSON.stringify(prepared).match(/bridge-media:\/\/[a-f0-9]{64}/)![0]
  const chunks: Buffer[] = []
  for (let offset = 0; offset < bytes.length; offset += 256 * 1024) {
    const chunk = JSON.parse(readMedia(dir, uri, { byte_offset: offset }).content[0]!.text)
    expect(chunk.total_bytes).toBe(bytes.length)
    chunks.push(Buffer.from(chunk.data, 'base64'))
  }
  const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex')
  expect(hash(Buffer.concat(chunks))).toBe(hash(bytes))
  expect(() => readMedia(dir, 'bridge-media://../../secret', {})).toThrow('Invalid')
})
it('reads unaligned base64 windows, final padding and offsets beyond EOF', () => {
  const dir = temp()
  const key = 'a'.repeat(64)
  const uri = 'bridge-media://' + key
  for (const bad of [{ byte_limit: '2' }, { byte_offset: null }, { byte_limit: 262145 }, { limit: 1 }])
    expect(() => readMedia(dir, uri, bad)).toThrow(/byte/)
  fs.mkdirSync(path.join(dir, 'media'))
  for (let size = 9; size <= 11; size++) {
    const data = Buffer.from(Array.from({ length: size }, (_, i) => i * 23))
    fs.writeFileSync(
      path.join(dir, 'media', key + '.json'),
      JSON.stringify({ type: 'base64', media_type: 'application/pdf', data: data.toString('base64') }),
    )
    for (let offset = 0; offset < size + 2; offset++) {
      for (const length of [1, 2, 3, 5]) {
        const page = JSON.parse(readMedia(dir, uri, { byte_offset: offset, byte_limit: length }).content[0]!.text)
        expect(page.total_bytes).toBe(size)
        expect(page.data).toBe(data.subarray(offset, offset + length).toString('base64'))
      }
    }
  }
})

it('bounds disk reads for a small page near the end of a large attachment', async () => {
  const file = path.join(temp(), 'large.json')
  const bytes = Buffer.alloc(6 * 1024 * 1024, 42)
  const start = bytes.length - 100
  const mime = 'application/pdf'
  await saveMedia(file, { type: 'base64', media_type: mime, data: bytes.toString('base64') })
  const reads = vi.spyOn(fs, 'readSync')
  const full = vi.spyOn(fs, 'readFileSync')
  const page = mediaPage(file, start, 17)
  const count = reads.mock.results.reduce((n, r) => n + Number(r.value), 0)
  expect(full).not.toHaveBeenCalled()
  expect(count).toBeGreaterThan(0)
  expect(count).toBeLessThan(320)
  expect(page).toEqual({
    mime_type: mime,
    total_bytes: bytes.length,
    data: bytes.subarray(start, start + 17).toString('base64'),
  })
})

it('reads reordered legacy JSON, escaped MIME and empty payloads', () => {
  const file = path.join(temp(), 'legacy.json')
  for (const data of ['', 'AAECAw==']) {
    const mime = 'text/plain; charset="utf-8"'
    fs.writeFileSync(file, JSON.stringify({ data, media_type: mime, type: 'base64' }, null, 2))
    expect(mediaPage(file, 1, 2)).toEqual({ mime_type: mime, total_bytes: data ? 4 : 0, data: data ? 'AQI=' : '' })
  }
})

it('keeps the previous snapshot on a failed publish and removes the temporary file', async () => {
  const dir = temp()
  const file = path.join(dir, 'cache.json')
  fs.writeFileSync(file, 'original')
  vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(new Error('rename failed'))
  await expect(saveMedia(file, { type: 'base64', media_type: 'text/plain', data: 'AA==' })).rejects.toThrow(
    'rename failed',
  )
  expect(fs.readFileSync(file, 'utf8')).toBe('original')
  expect(fs.readdirSync(dir)).toEqual(['cache.json'])
})

it('publishes duplicate content only once per history and retries a failed first write', async () => {
  const dir = temp()
  const block = { type: 'attachment', source: { type: 'base64', media_type: 'text/plain', data: 'AA==' } } as const
  const publish = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(new Error('publish failed'))
  const output = await nativeMedia([item('codex', [block, block, block])], {
    log: '',
    conversationDir: dir,
    conversationId: 'chat',
  })
  expect(publish).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(output)).toContain('publish failed')
  expect(JSON.stringify(output).match(/bridge-media:\/\/[a-f0-9]{64}/g)).toHaveLength(2)
})

it('does not acknowledge an agy step before its media file becomes readable', () => {
  const dir = temp(),
    input = path.join(dir, 'transcript', 'input'),
    output = path.join(dir, 'output'),
    picture = path.join(dir, 'steps', '0', 'picture')
  fs.mkdirSync(path.dirname(input), { recursive: true })
  fs.mkdirSync(path.dirname(picture), { recursive: true })
  fs.writeFileSync(
    input,
    JSON.stringify({
      type: 'USER_INPUT',
      status: 'DONE',
      step_index: 0,
      user_input: 'look',
      media: [{ mime_type: 'image/png', uri: `file://${picture}` }],
    }) + '\n',
  )
  const diagnostic = vi.fn(),
    projection = new AntigravityTranscript(input, output, 'native', diagnostic)
  projection.drain()
  expect(fs.readFileSync(output, 'utf8')).toBe('')
  fs.writeFileSync(picture, 'picture-bytes')
  projection.drain()
  expect(fs.readFileSync(output, 'utf8')).toContain(Buffer.from('picture-bytes').toString('base64'))
  expect(diagnostic).toHaveBeenCalled()
})
it('hydrates remote agy media before advancing its journal cursor', async () => {
  const dir = temp(),
    input = path.join(dir, 'input'),
    output = path.join(dir, 'output')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('remote-picture', { headers: { 'content-type': 'image/png' } })),
  )
  fs.writeFileSync(
    input,
    JSON.stringify({
      type: 'USER_INPUT',
      status: 'DONE',
      step_index: 0,
      user_input: 'look',
      media: [{ mime_type: 'image/png', uri: 'https://example.test/image' }],
    }) + '\n',
  )
  const projection = new AntigravityTranscript(input, output, 'native', vi.fn())
  projection.drain()
  expect(fs.readFileSync(output, 'utf8')).toBe('')
  await vi.waitFor(() => {
    projection.drain()
    expect(fs.readFileSync(output, 'utf8')).toContain(Buffer.from('remote-picture').toString('base64'))
  })
})
