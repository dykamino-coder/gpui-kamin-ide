import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { nativeMedia } from './media'
import { rememberAttachments } from './submission-attachments'
import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'
import type { LogItem } from './log-read'

const dirs: string[] = []
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-media-'))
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
  entries.forEach(({ entry }, i) => {
    entry.uuid = 'row-' + i
  })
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
  rememberAttachments('codex', 'shared', 'row-7', [{ path: file, name: 'uploaded.png', ext: 'png' }])
  rememberAttachments('codex', 'native', 'row-8', [{ path: file, name: 'uploaded.png', ext: 'png' }])
  rememberAttachments('claude', 'native', 'row-9', [{ path: file, name: 'uploaded.png', ext: 'png' }])
  const loaded = await nativeMedia(entries, context)
  expect(readAttachment.mock.calls).toEqual([[file], [file]])
  expect(loaded[7]!.entry.message!.content).toMatchObject([{ type: 'text' }, { type: 'image' }])
  expect(loaded[8]!.entry.message!.content).toMatchObject([{ type: 'text' }, { type: 'image' }])
  expect(loaded[9]).toBe(entries[9])
  expect(entries[7]!.entry.message!.content).toHaveLength(1)
})
