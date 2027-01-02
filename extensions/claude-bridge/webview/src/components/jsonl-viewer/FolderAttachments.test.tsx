// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { rememberOriginal, sendMessageToTab } from '../../lib/send-message'
import { receiveSubmission, submissions, pendingSubmissionRows, forgetSubmissions } from '../../signals/submissions'
import { UserEntry } from './UserEntry'
import { splitUploads } from '../../lib/split-uploads'

const root = document.createElement('div')
const file = 'C:\\Temp\\bridge-upload-' + 'a'.repeat(64) + '\\payload\\файл заметки.txt'
const second = file.replace('файл заметки', 'второй файл')
const folder = 'C:\\storage\\chat-folders\\fad9e93d-afc9-4cbb-b884-45f20d3bc284\\Папка с пробелами'
afterEach(() => act(() => render(null, root)))

it.each(['claude', 'codex', 'antigravity'])('%s renders mixed drops as named attachments', engine => {
  const content = ['List the names', file, second, folder].join('\r\n')
  act(() => render(<UserEntry entry={{ type: 'user', engine, message: { role: 'user', content } }} />, root))
  expect(root.querySelector('.entry-text')?.textContent).toBe('List the names')
  expect([...root.querySelectorAll('.user-attachment-chip')].map(el => el.textContent)).toEqual([
    'файл заметки.txt', 'второй файл.txt', 'Папка с пробелами/',
  ])
  expect([...root.querySelectorAll('.user-attachment-chip i')].map(el => el.className)).toEqual([
    'fas fa-file-lines', 'fas fa-file-lines', 'fas fa-folder',
  ])
  expect(root.textContent).not.toContain('C:\\')
})

it('recognizes folders alone and anywhere in the trailing list on either platform', () => {
  for (const files of [[folder], [folder, file], [file, folder], [folder.replaceAll('\\', '/')]]) {
    expect(splitUploads('look\n' + files.join('\n'))).toEqual({ text: 'look', files })
  }
  for (const path of ['C:\\private\\notes', '/private/notes', folder.replace('fad9e93d-afc9-4cbb-b884-45f20d3bc284', 'manual')]) {
    expect(splitUploads('look\n' + path)).toEqual({ text: 'look\n' + path, files: [] })
  }
})

it('hides the native pasted-content envelope around dropped attachments', () => {
  const content = `<pasted_content id="upload">List the names\n${file}\n${folder}</pasted_content id="upload">`
  act(() => render(<UserEntry entry={{ type: 'user', message: { role: 'user', content } }} />, root))
  expect(root.querySelector('.entry-text')?.textContent).toBe('List the names')
  expect(root.querySelectorAll('.user-attachment-chip')).toHaveLength(2)
  expect(root.textContent).not.toMatch(/pasted_content|C:\\/)
})

it.each(['claude', 'codex', 'antigravity'])('%s distinguishes a drop from the same typed paths before delivery', engine => {
  const attachments = ['Папка отчётов', 'первый файл.txt', 'второй файл.md'].map((name, i) => ({
    name, path: 'C:\\drop\\' + name, ext: ['/', 'txt', 'md'][i]!,
  }))
  const text = 'List the names\n/plain/report'
  const message = [text, ...attachments.map(a => a.path)].join('\n')
  try {
    const submitText = vi.fn()
    const api = { submitText } as unknown as KaminBridgeApi
    rememberOriginal(engine, message, { text, attachments })
    const id = sendMessageToTab(api, engine, message)
    expect(submitText).toHaveBeenCalledWith(engine, message, id, { text, attachments })
    sendMessageToTab(api, engine, message)
    const rows = pendingSubmissionRows([], submissions.value.get(engine)!)
    expect(rows.map(row => row.message.content)).toEqual([message, message])
    act(() => render(<UserEntry entry={{ ...rows[0]!, engine }} />, root))
    expect(root.querySelector('.entry-text')?.textContent).toBe(text)
    expect([...root.querySelectorAll('.user-attachment-chip')].map(el => el.textContent)).toEqual([
      'Папка отчётов/', 'первый файл.txt', 'второй файл.md',
    ])
    act(() => render(<UserEntry entry={{ ...rows[1]!, engine }} />, root))
    expect(root.querySelector('.entry-text')?.textContent).toBe(message)
    expect(root.querySelectorAll('.user-attachment-chip')).toHaveLength(0)
  } finally {
    forgetSubmissions(engine)
  }
})

it('keeps the chips between the read receipt and journal arrival after releasing the original draft', () => {
  const tab = 'early-read'
  try {
    const path = '/reports/notes'
    const message = 'Read\n' + path
    const draft = { text: 'Read', attachments: [{ name: 'notes', path, ext: '' }] }
    rememberOriginal(tab, message, draft)
    const id = sendMessageToTab({ submitText: vi.fn() } as unknown as KaminBridgeApi, tab, message)
    receiveSubmission(tab, { id, state: 'read', uuid: 'stored' })
    const list = submissions.value.get(tab)!
    expect(list[0]!.draft).toBeUndefined()
    const [row] = pendingSubmissionRows([], list)
    act(() => render(<UserEntry entry={row!} />, root))
    expect(root.querySelector('.user-attachment-chip')?.textContent).toBe('notes')
  } finally {
    forgetSubmissions(tab)
  }
})

it('distinguishes browser uploads from pasted references even under the upload root', () => {
  const tab = 'browser'
  try {
    const message = ['Read', file, folder].join('\n')
    const api = { submitText: vi.fn() } as unknown as KaminBridgeApi
    rememberOriginal(tab, message, { text: 'Read', attachments: [
      { name: 'файл заметки.txt', path: file, ext: 'txt' },
      { name: 'Папка с пробелами', path: folder, ext: '/' },
    ] })
    sendMessageToTab(api, tab, message)
    sendMessageToTab(api, tab, message)
    const [uploaded, typed] = pendingSubmissionRows([], submissions.value.get(tab)!)
    expect(splitUploads(message, uploaded!.attachmentKinds)).toEqual({ text: 'Read', files: [file, folder] })
    expect(splitUploads(message, typed!.attachmentKinds)).toEqual({ text: message, files: [] })
  } finally {
    forgetSubmissions(tab)
  }
})
