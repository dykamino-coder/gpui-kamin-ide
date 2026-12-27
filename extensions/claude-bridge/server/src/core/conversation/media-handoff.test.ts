import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { mediaData, nativeMedia } from './media'
import { rememberAttachments } from './submission-attachments'
import { portableTurns } from './portable-turns'
import { withContextBlock } from '../engine/context-block'
import type { LogItem } from './log-read'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const engines = ['claude', 'codex', 'antigravity'] as const
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each(engines)('recovers a %s upload only from its own shared chat', async (engine) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-upload-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  try {
    const file = '/client/uploads/only.png'
    const content = 'look\n' + file
    rememberAttachments(engine, 'shared', 'photo', [{ path: file, name: 'only.png', ext: 'png' }])
    const input: LogItem = {
      offset: 0,
      end: 1,
      entry: { type: 'user', engine, uuid: 'photo', sessionId: 'native', message: { role: 'user', content } },
    }
    const readAttachment = vi.fn(async () => ({ type: 'base64' as const, media_type: 'image/png', data: png }))
    const context = { log: '', readAttachment, conversationId: 'shared' }
    await nativeMedia([input], { ...context, conversationId: 'other' })
    expect(readAttachment).not.toHaveBeenCalled()
    const result = await nativeMedia([input], context)
    expect(readAttachment).toHaveBeenCalledExactlyOnceWith(file)
    expect(result[0]?.entry.message?.content).toMatchObject([
      { type: 'text' },
      { type: 'image', source: { data: png } },
    ])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

it('matches a Claude paste to its upload before injecting the image into Codex', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paste-upload-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  try {
    const file = '/client/uploads/card.png'
    const prompt = 'look\n' + file
    rememberAttachments('claude', 'native', 'card', [
      { path: file, name: 'card.png', ext: 'png' },
      { path: '/client/docs.png', name: 'docs.png', ext: '/' },
      { path: '/client/readme.txt', name: 'readme.txt', ext: 'txt' },
    ])
    const wrap = (text: string) => '\n<pasted_content id="6ae3">\n' + text + '\n</pasted_content id="6ae3">\n'
    const readAttachment = vi.fn(async () => ({ type: 'base64' as const, media_type: 'image/png', data: png }))
    const deliver = async (content: string, sessionId = 'native', uuid = 'card') => {
      const input: LogItem = {
        offset: 0,
        end: 1,
        entry: { type: 'user', uuid, sessionId, message: { role: 'user', content } },
      }
      const context = { log: '', conversationId: 'shared', readAttachment }
      return portableTurns(await nativeMedia([input], context), 'codex')
    }
    await deliver(wrap(prompt), 'other')
    await deliver(wrap(prompt), 'native', 'unattached')
    expect(readAttachment).not.toHaveBeenCalled()
    for (const text of [prompt, withContextBlock(prompt, 'earlier messages'), 'read the message file']) {
      const result = await deliver(wrap(text))
      expect(readAttachment).toHaveBeenCalledExactlyOnceWith(file)
      expect(JSON.stringify(result)).toContain(png)
      expect(JSON.stringify(result)).toContain('/client/docs.png')
      expect(JSON.stringify(result)).toContain('/client/readme.txt')
      expect(JSON.stringify(result)).not.toContain('Attachment unavailable')
      readAttachment.mockClear()
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

for (const engine of engines) {
  for (const target of engines) {
    if (engine === target) continue
    it.each(['user', 'assistant'] as const)(
      `${engine} to ${target} carries the %s image once without an extra path cache`,
      async (role) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-image-'))
        try {
          const input: LogItem = {
            offset: 0,
            end: 1,
            entry: {
              type: role,
              engine,
              uuid: 'photo',
              sessionId: 'fixture',
              message: {
                role,
                content: [{ type: 'image', source: { type: 'url', url: 'data:image/jpeg;base64,' + png } }],
              },
            },
          }
          const prepared = await nativeMedia([input], { log: '', conversationDir: dir, conversationId: 'fixture' })
          const turns = portableTurns(prepared, target)
          expect(turns).toHaveLength(1)
          expect(turns[0]).toMatchObject({
            role,
            content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } }],
          })
          expect(fs.readdirSync(dir)).toEqual([])
        } finally {
          fs.rmSync(dir, { recursive: true, force: true })
        }
      },
    )
  }
}

it.each(['AA', 'AA==', 'AB==', 'AAB=', 'AA\nAB', '__8=', 'AA==AA==', 'AA  ', 'AAAA AA=', ''])(
  'keeps base64 normalization for %j',
  async (data) => {
    const source = { type: 'base64' as const, media_type: 'image/png', data }
    const actual = await mediaData({ type: 'image', source })
    expect(actual.data).toBe(Buffer.from(data, 'base64').toString('base64'))
  },
)

it('avoids a full-size Buffer copy of a large canonical image', async () => {
  const data = Buffer.alloc(1024 * 1024, 197).toString('base64')
  const from = vi.spyOn(Buffer, 'from')
  const actual = await mediaData({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } })
  const decoded = from.mock.calls.map(([s]) => (typeof s === 'string' ? s.length : 0))
  from.mockRestore()
  expect(actual.data === data).toBe(true)
  expect(Math.max(...decoded)).toBeLessThanOrEqual(16)
})
