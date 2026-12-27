import { expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { SubmissionUploads } from './submission-uploads'
import { withContextBlock } from '../engine/context-block'
import { flushRowReceipts } from './attachment-storage'
import type { PtySession } from '../types/pty'
import {
  attachmentDisplay,
  promptProjection,
  recordAttachmentRow,
  recordTerminalAttachments,
  type AttachmentSend,
} from './attachment-rows'

const folder = '/tmp/reports'
const draft = { text: 'Read', attachments: [{ path: folder, name: 'reports', ext: '/' }] }
const content = draft.text + '\n' + folder

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-attachment-rows-'))
  const journal = path.join(root, 'chat.jsonl')
  const session = { settingsDir: root, jsonlWatcher: { getFilePath: () => journal } } as unknown as PtySession
  return { session, journal, root, close: () => fs.rmSync(root, { recursive: true, force: true }) }
}

it('binds a terminal drop to the new bytes even if an older identical prompt is replayed beside it', async () => {
  const { session, root, journal, close } = fixture()
  try {
    const row = (uuid: string, _pos: number) => ({
      type: 'user' as const,
      uuid,
      _pos,
      message: { role: 'user' as const, content },
    })
    const old = row('old', 0)
    fs.writeFileSync(journal, JSON.stringify(old) + '\n')
    const start = fs.statSync(journal).size
    const send: AttachmentSend = {
      text: content,
      original: draft,
      receipt: { id: 'drop', state: 'fallback' },
      attachmentDisplay: attachmentDisplay(session, content, draft),
    }
    const sends = new Map([['drop', send]])
    const fresh = row('fresh', start)
    const later = row('later', start + 100)
    recordTerminalAttachments(session, sends, [old, fresh])
    recordTerminalAttachments(session, sends, [later])
    const show = promptProjection(root)
    expect([old, fresh, later].map((entry) => show(entry).attachmentKinds)).toEqual([undefined, ['folder'], undefined])
    expect(show({ ...fresh, message: { content: 'Edited\n' + folder } }).attachmentKinds).toBeUndefined()
    expect(
      show({ ...fresh, message: { content: '<pasted_content id="7">Read\r\n' + folder + '</pasted_content id="7">' } })
        .attachmentKinds,
    ).toEqual(['folder'])
  } finally {
    await flushRowReceipts(root)
    close()
  }
})

it('projects queued prompts without the signed upload list while the journal retains it', async () => {
  const { session, root, close } = fixture()
  try {
    const attachments = ['png', 'pdf'].map((ext, i) => {
      const name = 'sample.' + ext
      return { ext, name, path: '/work/.bridge-uploads/bridge-upload-' + String(i).repeat(64) + '/payload/' + name }
    })
    const text = ['Read', ...attachments.map((a) => a.path)].join('\n')
    const uploads = new SubmissionUploads(session, 'chat', 'm', attachments)
    const signed = withContextBlock(text, uploads.context()!)
    const origin = { kind: 'plugin', name: 'kamin-bridge', asUser: true }
    const attachment = { type: 'queued_command', commandMode: 'prompt', source_uuid: 'm', origin }
    const display = attachmentDisplay(session, text, { text: 'Read', attachments })
    recordAttachmentRow(session, { text, attachmentDisplay: display }, 'q')
    await flushRowReceipts(root)
    for (const prompt of [signed, [{ type: 'text' as const, text: signed }]]) {
      const row = { type: 'attachment' as const, uuid: 'q', attachment: { ...attachment, prompt } }
      const visible = promptProjection(root)(row)
      expect(visible.attachmentKinds).toEqual(['file', 'file'])
      expect(visible.attachment?.prompt).toEqual(typeof prompt === 'string' ? text : [{ type: 'text', text }])
      expect(JSON.stringify(row).includes('Bridge uploads v1')).toBe(true)
    }
  } finally {
    close()
  }
})

it('does not mark a mismatched draft or a typed upload reference as a drop', async () => {
  const { session, root, close } = fixture()
  try {
    expect(attachmentDisplay(session, content + '-edited', draft)).toBeUndefined()
    const text = 'Read\n/tmp/bridge-upload-' + 'a'.repeat(64) + '/payload/example.txt'
    recordAttachmentRow(session, { text, attachmentDisplay: attachmentDisplay(session, text) }, 'typed')
    expect(promptProjection(root)({ type: 'user', uuid: 'typed', message: { content: text } }).attachmentKinds).toEqual(
      [],
    )
  } finally {
    await flushRowReceipts(root)
    close()
  }
})
