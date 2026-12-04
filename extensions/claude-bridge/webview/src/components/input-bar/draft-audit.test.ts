import { beforeEach, afterEach, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({ cleanups: [] as (() => void)[], storage: new Map<string, string>(),
  bridge: { saveDroppedFile: vi.fn(), getEditorSelection: vi.fn() } }))
vi.mock('preact/hooks', () => ({ useCallback: (fn: unknown) => fn, useRef: (current: unknown) => ({ current }),
  useLayoutEffect: (fn: () => (() => void) | undefined) => { const dispose = fn(); if (dispose) f.cleanups.push(dispose) } }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => f.bridge }))
vi.mock('../../lib/storage', () => ({ storage: {
  getItem: (k: string) => f.storage.get(k) ?? null,
  setItem: (k: string, v: string) => f.storage.set(k, v), removeItem: (k: string) => f.storage.delete(k),
} }))
vi.mock('../../lib/send-message', () => ({ sendMessageToTab: vi.fn() }))
vi.mock('../../lib/rejected-input-draft', () => ({ bindRejectedInputDraft: () => () => {}, appendDraftText: (a: string, b: string) => a + b }))
import { useInputDraft } from './useInputDraft'
import { useClipboardPaste } from '../../hooks/useClipboardPaste'
import { useTabSend } from './useTabSend'
import { bindWorkspaceDraft } from './workspace-draft-binding'
import { pendingAttachments } from '../../signals/ui'
import { activeTabId } from '../../signals/tabs'
import { attachActiveFile, hostEditorSelection } from '../../signals/file-viewer'
import type { KaminBridgeApi } from '../../../shared/types'

class Textarea extends EventTarget { value = ''; readOnly = false; style = { height: '' }; focus() {} }
const tick = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
beforeEach(() => {
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => fn())
  f.storage.clear(); f.bridge.saveDroppedFile.mockReset(); f.bridge.getEditorSelection.mockReset()
  pendingAttachments.value = []; attachActiveFile.value = false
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
})

it('queries selection when sending instead of using the last broadcast snapshot', async () => {
  attachActiveFile.value = true
  hostEditorSelection.value = { path: 'stale.ts', text: 'stale', startLine: 1, endLine: 1 }
  f.bridge.getEditorSelection.mockResolvedValue({ path: 'fresh.ts', text: 'fresh', startLine: 2, endLine: 2 })
  const message = await useTabSend(f.bridge as unknown as KaminBridgeApi).buildMessage({ value: 'question' } as HTMLTextAreaElement)
  expect(message).toContain('fresh.ts')
  expect(message).not.toContain('stale.ts')
})

it('does not inspect attachment payloads when only the text changes', () => {
  const el = new Textarea() as unknown as HTMLTextAreaElement
  let reads = 0
  const attachment = { path: '/image.png', name: 'image.png', ext: 'png', get dataUri() { reads++; return 'data:image/png;base64,AAAA' } }
  const save = vi.fn()
  const dispose = bindWorkspaceDraft({ ready: () => true, save, watch(_id, apply) { apply({ text: '', attachments: [attachment] }); return () => {} } }, 'a', el, () => {})
  reads = 0
  el.value = 'new text'; el.dispatchEvent(new Event('input'))
  expect(reads).toBe(0)
  expect(save).toHaveBeenCalledOnce()
  dispose()
})
