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
