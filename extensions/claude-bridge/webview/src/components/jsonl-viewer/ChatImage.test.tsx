// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { entryIsVisible, groupChatSegment } from '@kamin/bridge-client/chat-view'
import { HistoryImage } from './HistoryImage'
import { AssistantEntry } from './AssistantEntry'
import { UserEntry } from './UserEntry'
import { splitUploads } from '../../lib/split-uploads'
import { UploadImage } from './UploadImage'
import { AttachmentItem } from '../input-bar/AttachmentItem'

const root = document.createElement('div')
const src = 'data:image/png;base64,aGVsbG8='
const file = 'C:\\Client\\bridge-upload-' + 'a'.repeat(64) + '\\payload\\my image.png'
afterEach(() => {
  act(() => render(null, root))
  vi.unstubAllGlobals()
})

it('reserves the inline thumbnail from the first render through decode and eviction', () => {
  let visible!: (near: boolean) => void
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private notify: (entries: unknown[]) => void) {}
    observe(target: Element) {
      visible = isIntersecting => this.notify([{ target, isIntersecting, boundingClientRect: { width: 98, height: 42 } }])
    }
    unobserve() {}
    disconnect() {}
  })
  act(() => render(<HistoryImage src={src} alt="Chat image" />, root))
  const slot = root.querySelector('.inline-thumbnail')!
  expect(slot.textContent).toBe('')
  act(() => visible(true))
  expect(slot.querySelector('img')?.src).toBe(src)
  act(() => visible(false))
  expect(slot.querySelector('img')).toBeNull()
  expect(slot.getAttribute('style')).toBeFalsy()
})

it('restores a thumbnail from a sent upload when reopening history, never an arbitrary path', async () => {
  const readUploadImage = vi.fn().mockResolvedValue(src)
  vi.stubGlobal('kaminBridge', { readUploadImage })
  const content = 'look\r\n' + file
  expect(splitUploads(content)).toEqual({ text: 'look', files: [file] })
  expect(splitUploads(file + '\ncaption').files).toEqual([])
  expect(splitUploads('look\nC:\\private.png').files).toEqual([])
  for (let i = 0; i < 2; i++) {
    act(() => { render(<UserEntry entry={{ type: 'user', uuid: 'u', message: { role: 'user', content } }} />, root) })
    expect(readUploadImage).toHaveBeenCalledWith(file)
    await act(async () => { await readUploadImage.mock.results.at(-1)!.value })
    expect(root.querySelector('img')?.src).toBe(src)
    expect(root.querySelector('.entry-text')?.textContent).toBe('look')
    act(() => render(null, root))
  }
})

it('shares pending reads, bounds a burst and skips detached and offscreen requests', async () => {
  const created = vi.fn()
  const callbacks = new Map<Element, (visible: boolean) => void>()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private notify: (entries: unknown[]) => void) { created() }
    observe(element: Element) { callbacks.set(element, visible => this.notify([{ target: element, isIntersecting: visible }])) }
    unobserve(element: Element) { callbacks.delete(element) }
    disconnect() {}
  })
  const jobs: Array<{ resolve: (value: string) => void; reject: () => void }> = []
  const readUploadImage = vi.fn(() => new Promise<string>((resolve, reject) => jobs.push({ resolve, reject })))
  vi.stubGlobal('kaminBridge', { readUploadImage })
  const files = [file, file, ...Array.from({ length: 30 }, (_, i) => file.replace('my image', String(i)))]
  act(() => render(<>{files.map((path, i) => <UploadImage key={i} file={path} />)}</>, root))
  expect(readUploadImage).not.toHaveBeenCalled()
  const visible = [...callbacks.values()]
  expect(visible).toHaveLength(32)
  expect(created).toHaveBeenCalledOnce()
  act(() => visible.forEach(show => show(true)))
  expect(readUploadImage).toHaveBeenCalledTimes(3)
  expect(readUploadImage.mock.calls).toEqual([[file], [files[2]], [files[3]]])
  act(() => visible[4]!(false))
  await act(async () => { jobs[0]!.resolve(src) })
  expect(root.querySelectorAll('img')).toHaveLength(2)
  expect(readUploadImage).toHaveBeenLastCalledWith(files[5])
  await act(async () => { jobs[1]!.reject() })
  expect(readUploadImage).toHaveBeenLastCalledWith(files[6])
  act(() => render(null, root))
  await act(async () => { jobs.forEach(job => job.resolve(src)) })
  expect(readUploadImage).toHaveBeenCalledTimes(5)
  expect(callbacks.size).toBe(0)
})

it('releases offscreen uploads and checks the same path again before displaying it', async () => {
  let visible!: (value: boolean) => void
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private notify: (entries: unknown[]) => void) {}
    observe(target: Element) {
      visible = isIntersecting => this.notify([{ target, isIntersecting, boundingClientRect: { width: 140, height: 105 } }])
    }
    unobserve() {}
    disconnect() {}
  })
  const readUploadImage = vi.fn().mockResolvedValueOnce(src).mockResolvedValue(null)
  vi.stubGlobal('kaminBridge', { readUploadImage })
  act(() => render(<UploadImage file={file} />, root))
  act(() => visible(true))
  await act(async () => { await readUploadImage.mock.results[0]!.value })
  expect(root.querySelector('img')?.src).toBe(src)
  act(() => visible(false))
  expect(root.querySelector('img')).toBeNull()
  const frame = root.querySelector<HTMLElement>('.history-image')!
  expect(frame.style.height).toBe('105px')
  act(() => visible(true))
  await act(async () => { await readUploadImage.mock.results[1]!.value })
  expect(readUploadImage).toHaveBeenCalledTimes(2)
  expect(frame.style.height).toBe('')
  expect(root.querySelector('img')).toBeNull()
  expect(root.textContent).toBe('my image.png')
})

it('never reuses a verified image for a different path on the same row', async () => {
  const readUploadImage = vi.fn().mockResolvedValueOnce(src).mockResolvedValue(null)
  vi.stubGlobal('kaminBridge', { readUploadImage })
  act(() => render(<UploadImage file={file} />, root))
  await act(async () => { await readUploadImage.mock.results[0]!.value })
  expect(root.querySelector('img')?.src).toBe(src)
  act(() => render(<UploadImage file={file.replace('.png', '.txt')} />, root))
  expect(root.querySelector('img')).toBeNull()
  expect(root.textContent).toBe('my image.txt')
})

it('keeps an image outside the collapsed tool group even without accompanying prose', () => {
  const image = { type: 'image' as const, source: { type: 'url' as const, url: src } }
  const rows = groupChatSegment([{ type: 'assistant', uuid: 'mixed', message: { role: 'assistant',
    content: [image, { type: 'tool_use', name: 'Read', id: 't1', input: {} }] } }])
  expect(rows.map(row => row.type)).toEqual(['assistant', 'tool_group'])
  expect(rows[0]!.message?.content).toEqual([image])
  expect(entryIsVisible(rows[0]!, { isLatestSegment: true, toolResults: undefined, chainUuids: null })).toBe(true)
})

it.each(['assistant', 'user', 'composer'])('opens %s images, zooms and consumes Escape', role => {
  const image = { type: 'image' as const, source: { type: 'url' as const, url: src } }
  const entry = { type: role, uuid: 'a', message: { role, content: [image] } }
  const remove = vi.fn()
  const proto = HTMLDialogElement.prototype
  const showModal = proto.showModal
  const close = proto.close
  proto.showModal = function () { this.open = true }
  proto.close = function () { this.open = false }
  try {
    act(() => render(role === 'assistant' ? <AssistantEntry entry={entry} /> : role === 'user'
      ? <UserEntry entry={entry} />
      : <AttachmentItem attachment={{ name: 'my image.png', path: file, ext: 'png', dataUri: src }} onRemove={remove} />, root))
    act(() => root.querySelector<HTMLButtonElement>('.chat-image-thumb')!.click())
    const dialog = document.querySelector('dialog[open]')!
    expect(dialog.querySelector('img')?.src).toBe(src)
    const zoom = dialog.querySelector<HTMLButtonElement>('.chat-image-zoom')!
    const viewport = dialog.querySelector('.chat-image-viewport')!
    expect(viewport.contains(zoom)).toBe(true)
    expect(dialog.querySelector('.chat-image-close')?.parentElement).toBe(dialog)
    act(() => zoom.click())
    expect(zoom.getAttribute('aria-pressed')).toBe('true')
    const esc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    act(() => { document.dispatchEvent(esc) })
    document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape' }))
    expect(esc.defaultPrevented).toBe(true)
    expect(document.querySelector('dialog')).toBeNull()
    act(() => root.querySelector<HTMLButtonElement>('.chat-image-thumb')!.click())
    act(() => document.querySelector<HTMLElement>('.chat-image-viewport')!.click())
    expect(document.querySelector('dialog')).toBeNull()
    expect(remove).not.toHaveBeenCalled()
  } finally {
    act(() => render(null, root))
    proto.showModal = showModal
    proto.close = close
  }
})
