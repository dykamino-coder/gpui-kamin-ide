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

const cases = [
  ['A', 'AB', 'AB'],
  ['A', 'AA', 'AA'],
  ['AB', 'B', 'AB'],
  ['AB', 'A', 'AB'],
  ['AB', 'AB', 'AB'],
  ['AB', 'BA', 'AB'],
  ['ABC', 'BCB', 'ABCB'],
  ['AAB', 'AB', 'AAB'],
  ['AB', 'ABAA', 'ABAA'],
  ['AB', '', 'AB'],
]
it.each(
  cases.flatMap(([sent, media, expected]) =>
    [false, true].map((early) => ({ sent: sent!, media: media!, expected: expected!, early })),
  ),
)(
  'preserves upload order and multiplicity, uploads=$sent echo=$media early=$early',
  async ({ sent, media, expected, early }) => {
    const attachments = [...sent].map((letter, i) => {
      const name = letter + i + '.png'
      return { name, path: path.join(tmp, name), ext: 'png' }
    })
    const text = ['compare', ...attachments.map((a) => a.path)].join('\n')
    const original = { text: 'compare', attachments }
    const session = {
      id: 's',
      engine: 'codex',
      launchConfig: { resumeConversationId: 'chat' },
    } as unknown as PtySession
    const png = (n: number) => ({
      type: 'base64' as const,
      media_type: 'image/png',
      data: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, n]).toString('base64'),
    })
    const read = async (file: string) => png(path.basename(file).charCodeAt(0))
    receipts.registerSubmission(session, 'm', text, { original })
    const staged = receipts.submissionUploads(session, 'm')
    await staged?.prepare(read)
    const uploads = new CodexUploads()
    const prompt = uploads.prompt(text, original, read, 'm')
    if (typeof prompt === 'string') throw Error('missing prompt')
    expect(await prompt()).toHaveLength(sent.length + 1)
    const inline = [...media].map((c) => ({
      type: 'image' as const,
      url: 'data:image/png;base64,' + png(c.charCodeAt(0)).data,
    }))
    const rows = new CodexSubmissionRows()
    const identity = { threadId: 'chat', turnId: 't', at: 1 }
    const accepted = {
      ...identity,
      kind: 'turn.requestAccepted' as const,
      requestedEffort: null,
      clientUserMessageId: 'm',
    }
    const event = { ...identity, kind: 'message.user' as const, text, media: inline, id: 'row' } as Parameters<
      CodexUploads['project']
    >[0]
    if (!early) rows.observe(accepted, true)
    const match = rows.observe(event, true)
    const echo = uploads.project(event, match?.id)
    if (echo.kind !== 'message.user') throw Error('missing user event')
    const bound = early ? rows.observe(accepted, true) : match
    expect(bound).toEqual({ id: 'm', uuid: 'row' })
    if (media.startsWith(sent)) expect(echo.media).toEqual(early ? inline : inline.slice(sent.length))
    receipts.publishSubmission(session, { id: 'm', state: 'read', committed: true, uuid: bound!.uuid })
    const [entry] = new CodexTranscriptProjector().project(echo)
    const [out] = await nativeMedia([{ entry } as unknown as LogItem], {
      log: '',
      conversationId: 'chat',
      readAttachment: read,
    })
    const content = out!.entry.message!.content
    if (!Array.isArray(content)) throw Error('missing images')
    expect(content.filter((b) => b.type === 'image').map((b) => b.source)).toEqual(
      [...expected].map((c) => png(c.charCodeAt(0))),
    )
  },
)
