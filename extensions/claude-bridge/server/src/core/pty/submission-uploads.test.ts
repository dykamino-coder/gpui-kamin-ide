import 'reflect-metadata'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import type { PtySession } from '../types/pty'
import { submittedAttachments } from '../conversation/submission-attachments'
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
