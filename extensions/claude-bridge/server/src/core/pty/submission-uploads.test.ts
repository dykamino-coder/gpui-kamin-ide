import 'reflect-metadata'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import type { PtySession } from '../types/pty'
import { submittedAttachments } from '../conversation/submission-attachments'
import * as receipts from './submission-receipts'
import { CodexTranscriptProjector } from '../codex/transcript'
import { CodexSubmissionRows } from './codex-submission-rows'
import { CodexUploads } from '../codex/prompt-input'
import type { LogItem } from '../conversation/log-read'
import { nativeMedia } from '../conversation/media'
import { SubmissionUploads } from './submission-uploads'

let tmp: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-snapshots-'))
  vi.spyOn(process, 'cwd').mockReturnValue(tmp)
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4 })
})
const file = { path: '/work/x.png', name: 'x.png', ext: 'png' }
const make = () =>
  new SubmissionUploads({ engine: 'codex', conversation: { id: 'shared' } } as unknown as PtySession, 'native', 'msg', [
    file,
    file,
  ])
const image = (data: string) => ({ type: 'base64' as const, media_type: 'image/png', data })
it('freezes distinct positions even when the same path is supplied twice', async () => {
  const uploads = make()
  const identity = uploads.context()
  await uploads.prepare(vi.fn().mockResolvedValueOnce(image('eA==')).mockResolvedValueOnce(image('eQ==')))
  expect(await uploads.image(file.path, 0)).toEqual(image('eA=='))
  expect(await uploads.image(file.path, 1)).toEqual(image('eQ=='))
  expect(uploads.context()).toBe(identity)
})
it('rejecting during a read revokes the manifest and prevents a late receipt', async () => {
  const uploads = make()
  const pending = Promise.withResolvers<ReturnType<typeof image>>()
  const read = vi.fn(() => pending.promise)
  const prepared = uploads.prepare(read)
  uploads.record('native', { id: 'msg', state: 'cancelled', rejected: true })
  pending.resolve(image('eA=='))
  await prepared
  expect(read).toHaveBeenCalledOnce()
  uploads.record('native', { id: 'msg', state: 'read', uuid: 'row' })
  expect(uploads.context()).toBeNull()
  expect(submittedAttachments('codex', 'native', 'row')).toEqual([])
  await expect(uploads.image(file.path, 0)).rejects.toThrow('unavailable')
  await vi.waitFor(
    () => expect(fs.readdirSync(tmp, { recursive: true }).filter((f) => String(f).endsWith('.json'))).toEqual([]),
    { timeout: 10000 },
  )
})

it.each([
  [false, false],
  [true, false],
  [true, true],
  [false, true],
])('includes each image once, early echo=%s equal extra=%s', async (early, equal) => {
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
  const prompt = uploads.prompt(text, original, read, 'm')
  if (typeof prompt === 'string') throw Error('missing prompt')
  const input = await prompt()
  const extra = { type: 'image' as const, url: 'data:image/png;base64,' + png(equal ? 1 : 2).data }
  const rows = new CodexSubmissionRows()
  const identity = { threadId: 'chat', turnId: 't', at: 1 }
  const accepted = {
    ...identity,
    kind: 'turn.requestAccepted' as const,
    requestedEffort: null,
    clientUserMessageId: 'm',
  }
  const event = { ...identity, kind: 'message.user' as const, text, media: [input[1], extra], id: 'row' } as Parameters<
    CodexUploads['project']
  >[0]
  if (!early) rows.observe(accepted, true)
  const match = rows.observe(event, true)
  const echo = uploads.project(event, match?.id)
  if (echo.kind !== 'message.user') throw Error('missing user event')
  const bound = early ? rows.observe(accepted, true) : match
  expect(bound).toEqual({ id: 'm', uuid: 'row' })
  expect(echo.media).toContainEqual(extra)
  receipts.publishSubmission(session, { id: 'm', state: 'read', committed: true, uuid: bound!.uuid })
  const [entry] = new CodexTranscriptProjector().project(echo)
  const [out] = await nativeMedia([{ entry } as unknown as LogItem], {
    log: '',
    conversationId: 'chat',
    readAttachment: read,
  })
  const data = JSON.stringify(out!.entry.message!.content)
  if (!equal) expect(data).toContain(png(2).data)
  expect(data.split(png(1).data).length - 1).toBe(equal ? 2 : 1)
})
