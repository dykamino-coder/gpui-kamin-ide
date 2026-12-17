// A submission's life on the client: a refused send gives back exactly what the
// composer held, once, and a final outcome never comes back to life.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as draftPort from '../lib/input-draft-port'
import { rememberOriginal, sendMessageToTab } from '../lib/send-message'
import { storage } from '../lib/storage'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'
import type { JsonlEntryData } from '../types/jsonl'
import { jsonlEntriesByTab } from './jsonl'
import { forgetSubmissions, noteSubmissionRows, pendingSubmissionRows, receiveSubmission, submissions } from './submissions'

const file = { path: 'C:/work/screen.png', name: 'screen.png', ext: 'png' }
const bridge = () => ({ submitText: vi.fn(), submissionAction: vi.fn() }) as unknown as KaminBridgeApi
let serial = 0
let tab = ''

beforeEach(() => {
  tab = `lifecycle-${++serial}`
  jsonlEntriesByTab.value = new Map()
})
afterEach(() => {
  forgetSubmissions(tab)
  vi.restoreAllMocks()
})

/** What the composer does on Enter: the wire message carries the attachment
 *  paths (and editor context); the draft is what the user had in the box. */
function send(text: string): { id: string; message: string } {
  const message = `${text}\n\n\`\`\`json editor-context\n{}\n\`\`\`\n${file.path}`
  rememberOriginal(tab, message, { text, attachments: [file] })
  return { id: sendMessageToTab(bridge(), tab, message), message }
}
const refusal = (id: string, message: string) => ({
  id,
  text: message,
  state: 'cancelled' as const,
  rejected: true,
  warning: 'Message not sent: the chat is reconnecting.',
})

describe('a refused send returns the composer draft', () => {
  it('native: text and attachments come back once, before what was typed since', () => {
    const { id, message } = send('look at this')
    storage.setItem('input-draft:' + tab, 'typed meanwhile')
    receiveSubmission(tab, refusal(id, message))
    receiveSubmission(tab, refusal(id, message))
    receiveSubmission(tab, { ...refusal(id, message), snapshot: true })
    expect(storage.getItem('input-draft:' + tab)).toBe('look at this\ntyped meanwhile')
    expect(JSON.parse(storage.getItem('input-attachments:' + tab) ?? '[]')).toEqual([file])
  })

  it('browser host: one atomic edit carries the text and the attachments', () => {
    const edits: WorkspaceDraft[] = []
    let held: WorkspaceDraft = { text: '', attachments: [] }
    vi.spyOn(draftPort, 'inputDraftPort').mockReturnValue({
      watch: () => () => {},
      save: () => {},
      edit: (_id, change) => {
        held = change(held)
        edits.push(held)
      },
      ready: () => true,
    })
    const { id, message } = send('look at this')
    receiveSubmission(tab, refusal(id, message))
    receiveSubmission(tab, refusal(id, message))
    expect(edits).toEqual([{ text: 'look at this', attachments: [file] }])
  })

  it('a refusal for a message another view sent changes nothing here', () => {
    receiveSubmission(tab, refusal('elsewhere', 'their text'))
    expect(storage.getItem('input-draft:' + tab)).toBeNull()
  })
})

describe('final outcomes stay final beyond the display window', () => {
  it('a replayed receipt of an evicted, confirmed message does not reappear', () => {
    receiveSubmission(tab, { id: 'old', text: 'first question', state: 'read', uuid: 'u-old' })
    const row = { type: 'user', uuid: 'u-old', message: { role: 'user', content: 'first question' } } as JsonlEntryData
    jsonlEntriesByTab.value = new Map([[tab, [row]]])
    noteSubmissionRows(tab, [row])
    for (let i = 0; i < 300; i++)
      receiveSubmission(tab, { id: `later-${i}`, text: `m${i}`, state: 'read', committed: true })
    // The transcript window moved on; the server replays what it still holds.
    jsonlEntriesByTab.value = new Map([[tab, []]])
    receiveSubmission(tab, { id: 'old', text: 'first question', state: 'read', uuid: 'u-old', snapshot: true })
    const rows = pendingSubmissionRows([], submissions.value.get(tab) ?? [])
    expect(rows.map((r) => r.submissionId)).not.toContain('old')
  })

  it('a late refusal of an evicted, cancelled message neither returns a row nor a draft', () => {
    receiveSubmission(tab, { id: 'gone', text: 'cancelled text', state: 'cancelled' })
    for (let i = 0; i < 300; i++)
      receiveSubmission(tab, { id: `later-${i}`, text: `m${i}`, state: 'read', committed: true })
    receiveSubmission(tab, { id: 'gone', text: 'cancelled text', state: 'uncertain' })
    expect(submissions.value.get(tab)?.some((item) => item.id === 'gone')).toBe(false)
  })
})
