import { beforeEach, afterEach, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({ cleanups: [] as (() => void)[], storage: new Map<string, string>(),
  bridge: { saveDroppedFile: vi.fn(), getEditorSelection: vi.fn(), readClipboardFiles: async () => [] } }))
vi.mock('preact/hooks', () => ({ useCallback: (fn: unknown) => fn, useRef: (current: unknown) => ({ current }),
  useLayoutEffect: (fn: () => (() => void) | undefined) => { const dispose = fn(); if (dispose) f.cleanups.push(dispose) } }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => f.bridge }))
vi.mock('../../lib/storage', () => ({ storage: { batch: (apply: () => void) => apply(),
  getItem: (k: string) => f.storage.get(k) ?? null,
  setItem: (k: string, v: string) => f.storage.set(k, v), removeItem: (k: string) => f.storage.delete(k),
} }))
vi.mock('../../lib/send-message', () => ({ sendMessageToTab: vi.fn(), rememberOriginal: vi.fn() }))
import { useInputDraft } from './useInputDraft'
import { useClipboardPaste } from '../../hooks/useClipboardPaste'
import { useTabSend } from './useTabSend'
import { describeSelection } from './file-selection'
import { bindWorkspaceDraft } from './workspace-draft-binding'
import { pendingAttachments } from '../../signals/ui'
import { activeTabId, tabs } from '../../signals/tabs'
import { activeSelectionByTab, attachActiveFile, hostEditorSelection } from '../../signals/file-viewer'
import type { KaminBridgeApi, TabInfo } from '@kamin/bridge-contracts/types'

class Textarea extends EventTarget { value = ''; readOnly = false; style = { height: '' }; focus() {} }
const tick = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
beforeEach(() => {
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => fn())
  f.storage.clear(); f.bridge.saveDroppedFile.mockReset(); f.bridge.getEditorSelection.mockReset()
  pendingAttachments.value = []; attachActiveFile.value = false
  tabs.value = ['draft-a', 'draft-b', 'partial-retry', 'discard-resources'].map(id => ({ id, status: 'connected', engine: 'claude' }) as TabInfo)
})
afterEach(() => { f.cleanups.splice(0).reverse().forEach(fn => fn()); vi.unstubAllGlobals() })

it('keeps every delayed pasted file with the draft where the paste started', async () => {
  const el = new Textarea() as unknown as HTMLTextAreaElement
  activeTabId.value = 'draft-a'
  useInputDraft({ tabId: 'draft-a', textareaRef: { current: el }, setHasText() {} })
  let finish!: (bytes: ArrayBuffer) => void
  const first = { name: 'one.txt', type: 'text/plain', arrayBuffer: () => new Promise<ArrayBuffer>(r => { finish = r }) }
  const second = { name: 'two.txt', type: 'text/plain', arrayBuffer: async () => new ArrayBuffer(1) }
  f.bridge.saveDroppedFile.mockImplementation(async (_bytes, name) => `/saved/${name}`)
  useClipboardPaste().onPaste({ preventDefault() {}, clipboardData: { items: [first, second].map(file => ({ kind: 'file', type: file.type, getAsFile: () => file })) } } as unknown as ClipboardEvent)
  await tick()
  f.cleanups.splice(0).forEach(fn => fn())
  activeTabId.value = 'draft-b'
  useInputDraft({ tabId: 'draft-b', textareaRef: { current: el }, setHasText() {} })
  finish(new ArrayBuffer(1)); await tick()
  expect(pendingAttachments.value).toEqual([])
  f.cleanups.splice(0).forEach(fn => fn())
  activeTabId.value = 'draft-a'
  useInputDraft({ tabId: 'draft-a', textareaRef: { current: el }, setHasText() {} })
  expect(pendingAttachments.value.map(a => a.name)).toEqual(['one.txt', 'two.txt'])
  {
  // Partial batch failure retains bytes, identity and order across a host snapshot.
  f.bridge.saveDroppedFile.mockReset()
  const { attachFiles } = await import('../../lib/attach-files')
  const { draftOwner, draftValue, draftOperations, writeDraft } = await import('../../lib/draft-owner')
  const owner = draftOwner('partial-retry')
  let reads = 0
  const files = ['first.txt', 'second.txt'].map(name => ({ name, type: 'text/plain', arrayBuffer: async () => { reads++; return new ArrayBuffer(1) } }))
  let failed = false
  f.bridge.saveDroppedFile.mockImplementation(async (_bytes, name) => {
    if (name === 'first.txt' && !failed) { failed = true; throw new Error('Lost acknowledgement') }
    return `/saved/${name}`
  })
  attachFiles(f.bridge as unknown as KaminBridgeApi, files as File[], owner)
  await tick()
  expect(draftOperations.peek().find(op => op.owner === owner)?.status).toBe('failed')
  expect(draftValue(owner).attachments.map(a => a.name)).toEqual(['second.txt'])
  writeDraft(owner, structuredClone(draftValue(owner)))
  const op = draftOperations.peek().find(op => op.owner === owner)!
  const firstId = f.bridge.saveDroppedFile.mock.calls[0][2]
  op.retry(); await op.done
  expect(draftOperations.peek().filter(op => op.owner === owner)).toEqual([])
  expect(draftValue(owner).attachments.map(a => a.name)).toEqual(['first.txt', 'second.txt'])
  expect(f.bridge.saveDroppedFile.mock.calls[2][2]).toBe(firstId)
  expect(reads).toBe(2)
  }
  {
  // Discard releases the send barrier and aborts resources.
  const { startDraftOperation } = await import('../../lib/draft-owner')
  const { draftOwner, draftOperations, draftValue } = await import('../../lib/draft-owner')
  const cancelledOwner = draftOwner('discard-resources')
  let signal!: AbortSignal
  let finish!: (result: { text: string }) => void
  const op = startDraftOperation(cancelledOwner, 'Dictation', async (_id, current) => {
    signal = current
    return await new Promise(resolve => { finish = resolve })
  })
  op.discard()
  expect(signal.aborted).toBe(true)
  await op.done
  expect(draftOperations.peek()).not.toContain(op)
  finish({ text: 'late transcript' }); await tick()
  expect(draftValue(cancelledOwner).text).toBe('')
  }

})

it.each([true, false])('reads the current Enter selection synchronously (native host=%s)', native => {
  activeTabId.value = 'draft-a'
  attachActiveFile.value = true
  const fresh = { path: 'fresh.ts', text: 'fresh', startLine: 2, endLine: 2 }
  hostEditorSelection.value = native ? { tabId: 'draft-a', selection: fresh } : null
  activeSelectionByTab.value = new Map([['draft-a', native ? { ...fresh, path: 'wrong-tab.ts' } : fresh]])
  f.bridge.getEditorSelection.mockResolvedValue({ ...fresh, path: 'later.ts' })
  const message = useTabSend(f.bridge as unknown as KaminBridgeApi).buildMessage({ value: 'question' } as HTMLTextAreaElement)
  expect(message).toContain('fresh.ts')
  expect(message).not.toContain('later.ts')
  expect(f.bridge.getEditorSelection).not.toHaveBeenCalled()
})

it('sends all eight slices including empty and short lines, without counting separators', () => {
  const parts = ['ab', '', '😀', 'd', 'ef', 'gh', 'ij', 'kl']
  const ranges = parts.map((s, i) => [18 + i, 1, 18 + i, 1 + s.length, s.length] as const)
  const selection = { path: 'about.html', startLine: 18, endLine: 25, text: parts.join('\n'), ranges }
  expect(describeSelection(selection)).toMatchObject({ label: 'L18-L25', lines: 8, chars: 13 })
  hostEditorSelection.value = { tabId: 'draft-a', selection }
  attachActiveFile.value = true
  const send = useTabSend(f.bridge as unknown as KaminBridgeApi)
  const message = () => send.buildMessage(null, { text: 'hello', attachments: [] }, 'draft-a')
  expect(JSON.parse(message()!.split('\n')[3]!)).toMatchObject({
    openedFile: 'about.html', selectedRanges: ranges, selectedChars: 13, textInSelectedRange: parts.join('\n'),
  })
  attachActiveFile.value = false
  expect(message()).toBe('hello')
})

it('counts distinct touched lines across gaps and multiple selections of one line', () => {
  const base = { path: '/file', startLine: 3, endLine: 10, text: 'a\nb\nc\n' }
  expect(describeSelection({ ...base, ranges: [[3, 1, 3, 2, 1], [3, 4, 3, 5, 1], [10, 1, 11, 1, 2]] }))
    .toMatchObject({ lines: 2, chars: 4, label: '3 ranges' })
  expect(describeSelection({ ...base, text: '\n', ranges: [[3, 4, 3, 4, 0], [10, 1, 10, 1, 0]] }))
    .toMatchObject({ lines: 2, chars: 0, label: '2 carets' })
})

it('never sends the file of the chat in front into a different draft', () => {
  activeTabId.value = 'a'
  attachActiveFile.value = true
  const selection = { path: '/a/private.ts', text: 'private lines', startLine: 2, endLine: 3 }
  hostEditorSelection.value = { tabId: 'a', selection }
  activeSelectionByTab.value = new Map()
  const send = useTabSend(f.bridge as unknown as KaminBridgeApi)
  const message = (target: string) => send.buildMessage(null, { text: 'hello', attachments: [] }, target)
  expect(message('b')).toBe('hello')
  expect(message('a')).toContain('private lines')
  activeTabId.value = 'b'
  expect(message('b')).toBe('hello')
})

it('does not inspect attachment payloads when only the text changes', () => {
  const el = new Textarea() as unknown as HTMLTextAreaElement
  let reads = 0
  const attachment = { path: '/image.png', name: 'image.png', ext: 'png', get dataUri() { reads++; return 'data:image/png;base64,AAAA' } }
  const save = vi.fn()
  const dispose = bindWorkspaceDraft({ ready: () => true, save, edit: vi.fn(), watch(_id, apply) { apply({ text: '', attachments: [attachment] }); return () => {} } }, 'a', el, () => {})
  reads = 0
  el.value = 'new text'; el.dispatchEvent(new Event('input'))
  expect(reads).toBe(0)
  expect(save).toHaveBeenCalledOnce()
  dispose()
})
