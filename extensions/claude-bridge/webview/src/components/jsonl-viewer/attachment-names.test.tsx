// @vitest-environment jsdom
// An attachment is shown by its name. Its path on this machine must not reach
// a tooltip, a label or an image description, in the input or in the feed.
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { AttachmentItem } from '../input-bar/AttachmentItem'
import { UploadImage } from './UploadImage'

const root = document.createElement('div')
const src = 'data:image/png;base64,aGVsbG8='
const upload = (name: string) => `C:\\Client\\bridge-upload-${'a'.repeat(64)}\\payload\\${name}`
const folder = 'C:\\Client\\chat-folders\\00000000-0000-4000-8000-000000000001\\docs'
const item = (path: string, name: string, ext: string, dataUri?: string) =>
  <AttachmentItem attachment={{ path, name, ext, dataUri }} onRemove={() => {}} />

afterEach(() => {
  act(() => render(null, root))
  vi.unstubAllGlobals()
})

it.each([
  ['a picture in the input', 'shot.png', item(upload('shot.png'), 'shot.png', 'png')],
  ['a picked picture with its preview', 'shot.png', item('C:\\Client\\shot.png', 'shot.png', 'png', src)],
  ['a file in the input', 'notes.txt', item('C:\\Client\\notes.txt', 'notes.txt', 'txt')],
  ['a file without a stored name', 'notes.txt', item('/home/client/notes.txt', '', 'txt')],
  ['a picture in the feed', 'shot.png', <UploadImage file={upload('shot.png')} />],
  ['a file in the feed', 'notes.txt', <UploadImage file={upload('notes.txt')} />],
  ['a folder in the feed', 'docs/', <UploadImage file={folder} />],
])('%s shows its name, not its path', async (_what, name, view) => {
  vi.stubGlobal('kaminBridge', { readUploadImage: async () => src })
  await act(async () => { render(view, root) })
  const shown = [root, ...root.querySelectorAll('*')].flatMap(node =>
    ['title', 'data-tooltip', 'aria-label', 'alt'].map(attribute => node.getAttribute(attribute) ?? ''))
  shown.push(root.textContent ?? '')
  expect(shown.some(text => text.includes(name))).toBe(true)
  expect(shown.filter(text => /client/i.test(text))).toEqual([])
})
