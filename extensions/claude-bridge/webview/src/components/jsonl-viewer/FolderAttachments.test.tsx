// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { UserEntry } from './UserEntry'
import { splitUploads } from './UploadImage'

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
