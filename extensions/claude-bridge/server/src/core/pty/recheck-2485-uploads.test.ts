import 'reflect-metadata'
import { expect, it, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { PtySession } from '../types/pty'
import type { LogItem } from '../conversation/log-read'
import * as receipts from './submission-receipts'
import { CodexUploads } from '../codex/prompt-input'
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

const source = { conversationId: 'chat', engine: 'claude', model: null, target: 'codex' } as const
it.each([false, true])('a signed upload still awaiting a row receipt at upgrade, uploadId=%s', async (modern) => {
  const files = modern ? [{ ...attachments[0]!, uploadId: 'unique' }] : attachments
  const text = withContextBlock(typed, uploadContext('chat', undefined, 'sent', files)!)
  await saveMedia(uploadFile('claude', 'chat', 'sent', modern ? 'unique' : file), old)
  const readAttachment = vi.fn(async () => changed)
  const { items } = prepareDelivery(null, [row('claude', text, 'a')], source, undefined)
  expect(items[0]!.uploads?.id).toBe('sent')
  const out = await nativeMedia(items, { log: '', conversationId: 'chat', readAttachment })
  expect(readAttachment).not.toHaveBeenCalled()
  expect(JSON.stringify(out[0]!.entry.message!.content)).toContain(old.data)
})
it('processing the quotation in a later range first may not take the real upload', async () => {
  const files = [{ ...attachments[0]!, uploadId: 'unique' }]
  const text = withContextBlock(typed, uploadContext('chat', undefined, 'sent', files)!)
  await saveMedia(uploadFile('claude', 'chat', 'sent', 'unique'), old)
  const first = row('claude', text, 'a')
  const quote = { ...row('claude', 'quotation:\n\n' + text, 'b'), offset: 100, end: 200 }
  const log = path.join(tmp, 'both.jsonl')
  fs.writeFileSync(log, [first, quote].map((x) => JSON.stringify(x.entry) + '\n').join(''))
  const replay = async (r: LogItem) => {
    const { items } = prepareDelivery(null, [r], source, undefined)
    return JSON.stringify((await nativeMedia(items, { log, conversationId: 'chat' }))[0]!.entry.message!.content)
  }
  const second = await replay(quote)
  rememberAttachments('claude', 'chat', 'a', files, 'sent')
  expect.soft(second).not.toContain(old.data)
  expect(await replay(first)).toContain(old.data)
})
it.each([true, false])('binds the original even if the quote range is delivered first, uploadId=%s', async (modern) => {
  const dir = path.join(tmp, 'data', 'submission-attachments', hash('claude\0chat'))
  const image = old
  const file = { path: '/work/a.png', name: 'a.png', ext: 'png', ...(modern ? { uploadId: 'unique' } : {}) }
  const id = modern ? 'current' : 'previous'
  fs.mkdirSync(dir, { recursive: true })
  const key = hash(JSON.stringify([id, file.uploadId ?? file.path]))
  fs.writeFileSync(path.join(dir, 'image-' + key + '.json'), JSON.stringify(image))
  const manifest = { owner: 'chat', id, attachments: [file] }
  const text = withContextBlock(
    'look\n' + file.path,
    '<bridge-context>\nBridge uploads v1 ' + JSON.stringify(manifest) + '\n</bridge-context>',
  )
  const row = (uuid: string, content: string) => ({
    type: 'user',
    engine: 'claude',
    sessionId: 'chat',
    uuid: id + uuid,
    message: { role: 'user', content },
  })
  const a = row('a', text),
    b = row('b', 'quote:\n\n' + text)
  const line = JSON.stringify(a) + '\n',
    body = line + JSON.stringify(b) + '\n'
  const log = path.join(process.cwd(), id + '.jsonl')
  fs.writeFileSync(log, body)
  const run = async (entry: unknown, offset: number, end: number) => {
    const { items } = prepareDelivery(
      null,
      [{ entry: entry as LogItem['entry'], offset, end }],
      { conversationId: 'chat', engine: 'claude', model: null, target: 'codex' },
      undefined,
    )
    const [result] = await nativeMedia(items, { log, conversationId: 'chat' })
    return JSON.stringify(result!.entry.message!.content)
  }
  expect.soft(await run(b, line.length, body.length)).not.toContain(image.data)
  expect(await run(a, 0, line.length)).toContain(image.data)
})
it('preserves a composer upload alongside an additional inline image', async () => {
  const file = path.join(tmp, 'photo.png')
  const text = 'compare\n' + file
  const original = { text: 'compare', attachments: [{ name: 'photo.png', path: file, ext: 'png' }] }
  const session = { id: 's', engine: 'codex', launchConfig: { resumeConversationId: 'chat' } } as unknown as PtySession
  const png = (n: number) => ({
    type: 'base64' as const,
    media_type: 'image/png',
    data: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, n]).toString('base64'),
  })
  const read = async () => png(1)
  receipts.registerSubmission(session, 'm', text, { original })
  const staged = receipts.submissionUploads(session, 'm')
  await staged?.prepare(read)
  const uploads = new CodexUploads()
  const input = await (uploads.prompt(text, original, read, 'm') as () => Promise<unknown[]>)()
  const extra = { type: 'image', url: 'data:image/png;base64,' + png(2).data }
  const echo = uploads.project(
    { kind: 'message.user', text, media: [input[1], extra] } as Parameters<CodexUploads['project']>[0],
    'm',
  )
  if (echo.kind !== 'message.user') throw Error('missing user event')
  expect(echo.media).toEqual([extra])
  receipts.publishSubmission(session, { id: 'm', state: 'read', committed: true, uuid: 'row' })
  const content = [
    { type: 'text', text },
    ...echo.media!.map((source) => ({ type: 'image', source: { type: 'url', url: source.url } })),
  ]
  const entry = { type: 'user', engine: 'codex', sessionId: 'chat', uuid: 'row', message: { role: 'user', content } }
  const [out] = await nativeMedia([{ entry } as unknown as LogItem], {
    log: '',
    conversationId: 'chat',
    readAttachment: read,
  })
  const data = JSON.stringify(out!.entry.message!.content)
  expect(data).toContain(png(2).data)
  expect(data).toContain(png(1).data)
})

it('uses the pre-upgrade signed storage owner alongside an unrelated inline image', async () => {
  const owner = 'root:pre-native'
  const text = withContextBlock(typed, uploadContext(owner, undefined, 'sent', attachments)!)
  await saveMedia(uploadFile('claude', owner, 'sent', file), old)
  const content = [
    { type: 'text', text },
    { type: 'image', source: changed },
  ]
  const item = row('claude', content)
  item.uploads = { owner: 'chat', cacheOwner: owner, id: 'sent', attachments }
  const [out] = await nativeMedia([item], { log: '', conversationId: 'chat' })
  const result = JSON.stringify(out!.entry.message!.content)
  expect(result).toContain(old.data)
  expect(result).toContain(changed.data)
})
