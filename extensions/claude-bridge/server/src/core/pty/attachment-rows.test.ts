import { expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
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
