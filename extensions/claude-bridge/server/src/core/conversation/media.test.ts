import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { mediaData, nativeMedia, readMedia } from './media'
import { portableTurns } from './portable-turns'
import type { ContentBlock } from '../../shared/jsonl-types'
import type { LogItem } from './unified-log'
import { AntigravityTranscript } from '../pty/antigravity-transcript'

const dirs: string[] = []
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-media-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  vi.unstubAllGlobals()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const engines = ['claude', 'codex', 'antigravity'] as const
const item = (engine: (typeof engines)[number], blocks: ContentBlock[]): LogItem => ({
  offset: 0,
  end: 100,
  entry: { type: 'user', uuid: 'media', engine, sessionId: 'native', message: { role: 'user', content: blocks } },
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
        const prepared = await nativeMedia([input], path.join(dir, 'log'), dir)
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
  const prepared = await nativeMedia([input], path.join(dir, 'log'), dir)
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
