import { expect, it } from 'vitest'
import { promptTitle } from './session-title'

it('removes native paste markup and attachment lines before selecting a prompt title', () => {
  expect(
    promptTitle({
      type: 'user',
      uuid: 'attachment-title-test',
      message: {
        role: 'user',
        content:
          '<pasted_content id="6ae3">\nList the names of the files\nC:\\Temp\\file.txt\n</pasted_content id="6ae3">',
      },
    }),
  ).toBe('List the names of the files')
})

// INC-2026-0176: a folder and two files with Cyrillic names and spaces, dropped
// together; the CLI wraps the prompt in its paste envelope. The title is what the
// user typed, never the envelope or a local path.
it('titles a dropped folder and two files by the typed prompt alone', () => {
  const upload = 'C:\\Temp\\bridge-upload-' + 'b'.repeat(64) + '\\payload\\'
  const folder = 'C:\\storage\\chat-folders\\fad9e93d-afc9-4cbb-b884-45f20d3bc284\\Папка с пробелами'
  const content = [
    '<pasted_content id="0176">',
    'Перечисли имена файлов',
    `${upload}первый файл.txt`,
    `${upload}второй файл.md`,
    folder,
    '</pasted_content id="0176">',
  ].join('\n')
  expect(promptTitle({ type: 'user', uuid: 'folder-drop-title', message: { role: 'user', content } })).toBe(
    'Перечисли имена файлов',
  )
})
