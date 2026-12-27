import { state } from './session-test-server.test-support'
import { afterAll, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { removeSessionHome } from '../../../test-support/session-home'
import type { PtySession } from '../types/pty'
import { transcriptPathOf } from '../conversation/native-paths'
import { attachmentDisplay, promptProjection, recordAttachmentRow } from './attachment-rows'
import { findOrRecreateSettingsDir } from './session-resume-helpers'
import { flushRowReceipts } from './attachment-storage'
import { SESSIONS_BASE } from './session-paths'
import { archiveTranscriptForSession, dropArchivedTranscript, archivedTranscriptPath } from './transcript-archive'
import { removeSessionDirectory } from './conversation-removal'
import { copyThreadTranscript } from './codex-thread-branch'
import { uploadDirectory } from './session-uploads'
import { CodexNavigationProjection } from './codex-navigation-projection'

afterAll(() => removeSessionHome(state.home))
function fixture() {
  const id = randomUUID()
  const root = path.join(SESSIONS_BASE, 'tid-a', randomUUID())
  expect(root.startsWith(state.home + path.sep)).toBe(true)
  fs.mkdirSync(root, { recursive: true })
  const file = transcriptPathOf(root, id)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const text = 'Read\n/reports'
  const row = { type: 'user' as const, uuid: 'saved', sessionId: id, turnId: 'one', message: { content: text } }
  const typed = { ...row, uuid: 'typed', turnId: 'two' }
  fs.writeFileSync(file, JSON.stringify(row) + '\n' + JSON.stringify(typed) + '\n')
  const session = { settingsDir: root } as PtySession
  const draft = { text: 'Read', attachments: [{ name: 'reports', path: '/reports', ext: '/' }] }
  recordAttachmentRow(
    session,
    { text, original: draft, attachmentDisplay: attachmentDisplay(session, text, draft) },
    row.uuid,
  )
  // Only the in-flight publication is available in this same turn of the event loop.
  expect(fs.existsSync(path.join(uploadDirectory(root), 'rows'))).toBe(false)
  expect(promptProjection(root)(row).attachmentKinds).toEqual(['folder'])
  return { root, id, file, row, typed, session }
}

it('recovers chips after both the working directory and the native transcript were swept', async () => {
  const { root, id, file, row, typed } = fixture()
  expect(await archiveTranscriptForSession(root, id)).toBe(true)
  fs.rmSync(file)
  fs.rmSync(root, { recursive: true })
  expect(await findOrRecreateSettingsDir(id, 'tid-a')).toBe(root)
  const show = promptProjection(root)
  expect(show(row).attachmentKinds).toEqual(['folder'])
  expect(show(typed).attachmentKinds).toBeUndefined()
  const archive = path.dirname(archivedTranscriptPath(id)!)
  expect(dropArchivedTranscript(id, new Set([path.basename(path.dirname(file))]))).toBe(true)
  expect(fs.existsSync(archive)).toBe(false)
})

it('keeps a retained drop after rewind and removes the working copies only with the last chat', async () => {
  const { root, id, file, row, session } = fixture()
  await flushRowReceipts(root)
  const change = new CodexNavigationProjection(session, file, () => {})
  await change.prepare('two')
  await change.apply()
  const kept = JSON.parse(fs.readFileSync(file, 'utf8'))
  expect(kept.uuid).toBe(row.uuid)
  const branch = randomUUID()
  await copyThreadTranscript(file, id, branch)
  fs.rmSync(file)
  const remove = (deleted: string) => {
    const mark = path.join(root, 'mark')
    fs.writeFileSync(mark, '')
    removeSessionDirectory(root, mark, new Set([deleted]), [])
  }
  remove(id)
  const copy = transcriptPathOf(root, branch)
  const branchRow = JSON.parse(fs.readFileSync(copy, 'utf8'))
  expect(promptProjection(root)(branchRow).attachmentKinds).toEqual(['folder'])
  fs.rmSync(copy)
  remove(branch)
  expect(fs.existsSync(root)).toBe(false)
})

it('publishes the display receipt on disk without retaining a copy when archiving is off', async () => {
  const { root, id, row } = fixture()
  try {
    vi.stubEnv('KAMIN_TRANSCRIPT_ARCHIVE', 'off')
    await flushRowReceipts(root)
    expect(promptProjection(root)(row).attachmentKinds).toEqual(['folder'])
    expect(await archiveTranscriptForSession(root, id)).toBe(false)
    expect(fs.existsSync(path.dirname(archivedTranscriptPath(id)!))).toBe(false)
  } finally {
    vi.unstubAllEnvs()
  }
})
