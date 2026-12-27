import 'reflect-metadata'
import { expect, it, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { nativeMedia } from '../conversation/media'
import { uploadContext } from '../conversation/upload-manifest'
import { rememberAttachments, uploadFile } from '../conversation/submission-attachments'
import { withContextBlock } from '../engine/context-block'
import { prepareDelivery } from '../conversation/prepare-delivery'
import { saveMedia } from '../conversation/media-sidecar'
import { portableTurns } from '../conversation/portable-turns'
let tmp: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'recheck85-'))
  vi.spyOn(process, 'cwd').mockReturnValue(tmp)
  vi.stubEnv('HOME', tmp)
  vi.stubEnv('USERPROFILE', tmp)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4 })
})
const file = '/work/photo.png',
  attachments = [{ path: file, name: 'photo.png', ext: 'png' }]
const typed = 'compare\n' + file
const png = (suffix: string) => ({
  type: 'base64' as const,
  media_type: 'image/png',
  data: Buffer.from('89504e470d0a1a0a' + suffix, 'hex').toString('base64'),
})
const old = png('01'),
  changed = png('02')
const hash = (v: string) => createHash('sha256').update(v).digest('hex')
const row = (engine: string, content: unknown, uuid = 'row') =>
  ({
    offset: 0,
    end: 100,
    entry: { type: 'user', engine, uuid, sessionId: 'chat', message: { role: 'user', content } },
  }) as import('../conversation/log-read').LogItem
it.each(['claude', 'codex', 'antigravity'])('%s cancelled upload then ONE actual plain message', async (engine) => {
  // old registerSubmission saved even before read. Cancelled never reached the log.
  const dir = path.join(tmp, 'data', 'submission-attachments', hash(engine + '\0chat'))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, hash(typed) + '.json'), JSON.stringify([file]))
  const plain = row(engine, typed)
  const log = path.join(tmp, 'chat.jsonl')
  fs.writeFileSync(log, JSON.stringify(plain.entry) + '\n')
  const readAttachment = vi.fn(async () => changed)
  const out = await nativeMedia([plain], { log, conversationId: 'chat', readAttachment })
  expect.soft(readAttachment).not.toHaveBeenCalled()
  expect(out[0]?.entry.message?.content).toBe(typed)
})
it('a literal copy of an earlier prompt does not attach the previous submission to a new row', async () => {
  const text = withContextBlock(typed, uploadContext('chat', undefined, 'sent', attachments)!)
  const source = { conversationId: 'chat', engine: 'claude', model: null, target: 'codex' } as const
  rememberAttachments('claude', 'chat', 'a', attachments, 'sent')
  const { items } = prepareDelivery(
    null,
    [row('claude', text, 'a'), { ...row('claude', 'quotation:\n\n' + text, 'b'), offset: 100, end: 200 }],
    source,
    undefined,
  )
  const readAttachment = vi.fn(async () => old)
  const out = portableTurns(await nativeMedia(items, { log: '', conversationId: 'chat', readAttachment }), 'codex')
  expect(out).toHaveLength(2)
  expect(JSON.stringify(out[0])).toContain(old.data)
  expect(JSON.stringify(out[1])).not.toContain(old.data)
})
it('Codex first send cached by shared chat: receipt alone must still recover original bytes', async () => {
  await saveMedia(uploadFile('codex', 'shared', 'sent', file), old)
  rememberAttachments('codex', 'chat', 'row', attachments, 'sent')
  const readAttachment = vi.fn(async () => changed)
  const [out] = await nativeMedia([row('codex', typed)], { log: '', conversationId: 'shared', readAttachment })
  expect.soft(readAttachment).not.toHaveBeenCalled()
  expect(JSON.stringify(out)).toContain(old.data)
})
it('a saved inline image and its typed receipt after file replacement', async () => {
  rememberAttachments('codex', 'chat', 'row', attachments, 'sent')
  const input = row('codex', [
    { type: 'text', text: typed },
    { type: 'image', source: old },
  ])
  const [out] = await nativeMedia([input], { log: '', conversationId: 'chat', readAttachment: async () => changed })
  expect(JSON.stringify(out)).toContain(old.data)
  expect(JSON.stringify(out)).not.toContain(changed.data)
})
it('a row receipt for another uuid does not authorize a read', async () => {
  rememberAttachments('codex', 'chat', 'another', attachments, 'sent')
  const readAttachment = vi.fn(async () => old)
  await nativeMedia([row('codex', typed)], { log: '', conversationId: 'chat', readAttachment })
  expect(readAttachment).not.toHaveBeenCalled()
})

it('keeps two equal originals distinct and never fills a missing snapshot from a changed file', async () => {
  const files = [
    { ...attachments[0]!, uploadId: 'one' },
    { ...attachments[0]!, path: '/work/second.png', uploadId: 'two' },
  ]
  for (const f of files) await saveMedia(uploadFile('codex', 'shared', 'sent', f.uploadId), old)
  rememberAttachments('codex', 'chat', 'row', files, 'sent', 'shared')
  const readAttachment = vi.fn(async () => changed)
  const deliver = async () =>
    JSON.stringify(await nativeMedia([row('codex', typed)], { log: '', conversationId: 'shared', readAttachment }))
  expect((await deliver()).split(old.data)).toHaveLength(3)
  fs.unlinkSync(uploadFile('codex', 'shared', 'sent', 'one'))
  const result = await deliver()
  expect(result.split(old.data)).toHaveLength(2)
  expect(result).toContain('Attachment unavailable')
  expect(readAttachment).not.toHaveBeenCalled()
})
