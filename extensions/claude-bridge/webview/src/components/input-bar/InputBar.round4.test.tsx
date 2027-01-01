// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ sent: vi.fn(), stop: vi.fn(), selection: vi.fn() }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ getConfig: async () => ({}), listSkills: async () => [], interruptSession: f.stop, getEditorSelection: f.selection }) }))
vi.mock('../../lib/send-message', () => ({ sendMessageToTab: (...args: unknown[]) => f.sent(...args), rememberOriginal: vi.fn() }))
vi.mock('../../hooks/useInputHistory', () => ({ useInputHistory: () => ({ push() {}, reset() {} }) }))
vi.mock('../../hooks/useClipboardPaste', () => ({ useClipboardPaste: () => ({ onPaste() {} }) }))
vi.mock('../../hooks/useVoiceInput', () => ({ useVoiceInput: () => [{}, { setVisible() {} }] }))
vi.mock('./InputControls', () => ({ InputControls: () => null }))
vi.mock('./AttachButton', () => ({ AttachButton: () => null }))
vi.mock('./VoiceButton', () => ({ VoiceButton: () => null }))
vi.mock('./UsageLimitsRow', () => ({ UsageLimitsRow: () => null }))
vi.mock('./ScrollDownPill', () => ({ ScrollDownPill: () => null }))
vi.mock('./ActiveFileStatusBar', () => ({ ActiveFileStatusBar: () => null }))
import { InputBar } from './InputBar'
import { activeTabId, tabs } from '../../signals/tabs'
import { tabPromptReady } from '../../signals/connection'
import { boundTabId } from '../../signals/session-binding'
import { attachActiveFile, hostEditorSelection } from '../../signals/file-viewer'
import { draftOperations, draftOwner, flushOwnedDraft, ownsDraft, returnToDraft, startDraftOperation } from '../../lib/draft-owner'
import { attachFiles } from '../../lib/attach-files'
import { pendingAttachments } from '../../signals/ui'
import { storage } from '../../lib/storage'
import { toasts } from '../../signals/toasts'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import type { TabInfo } from '@kamin/bridge-contracts/types'
let root: HTMLDivElement
let serial = 0
const tick = async () => { await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }) }
const field = () => root.querySelector('textarea')!
const button = () => root.querySelector<HTMLButtonElement>('.send-btn')!
async function type(value: string) { await act(() => { field().value = value; field().dispatchEvent(new Event('input', { bubbles: true })) }) }
function enterNow() { field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) }
beforeEach(() => {
  root = document.createElement('div'); document.body.append(root)
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { fn(0); return 1 })
  f.sent.mockClear(); f.stop.mockClear(); f.selection.mockReset().mockResolvedValue(null)
  attachActiveFile.value = false
  const id = 'round4-' + ++serial
  tabs.value = [{ id, status: 'connected', engine: 'claude' } as TabInfo]
  activeTabId.value = id; boundTabId.value = id; tabPromptReady.value = new Map([[id, true]])
})
afterEach(async () => {
  await act(() => render(null, root)); root.remove()
  for (const op of draftOperations.peek()) op.discard()
  vi.unstubAllGlobals()
})
async function mount() { await act(() => render(<InputBar />, root)); await tick() }
it.each(['claude', 'codex', 'antigravity'] as const)('%s: pending input blocks Enter; completion never auto-sends', async engine => {
  tabs.value = tabs.peek().map(tab => ({ ...tab, engine }))
  await mount(); await type('message')
  const id = activeTabId.peek()!
  for (const label of ['File selection', 'Dictation']) {
    let finish!: () => void
    startDraftOperation(draftOwner(id), label, () => new Promise(resolve => { finish = () => resolve({}) }), label === 'Dictation' ? 'transcribing' : 'file')
    await tick()
    expect(button().disabled).toBe(true)
    expect(root.textContent).toContain(label === 'Dictation' ? 'Transcribing…' : 'Attaching file…')
    await act(() => enterNow())
    expect(field().value).toBe('message'); expect(f.sent).not.toHaveBeenCalled()
    finish(); await tick()
    expect(f.sent).not.toHaveBeenCalled(); expect(button().disabled).toBe(false)
  }
})
it.each(['claude', 'codex', 'antigravity'] as const)('%s: ready Enter transports synchronously with current context; empty Enter does nothing', async engine => {
  tabs.value = tabs.peek().map(tab => ({ ...tab, engine }))
  await mount(); await type('message')
  const id = activeTabId.peek()!
  attachActiveFile.value = true
  hostEditorSelection.value = { tabId: id, selection: { path: '/now.ts', startLine: 1, endLine: 1, text: 'selection at Enter' } }
  await act(() => {
    enterNow()
    expect(f.sent).toHaveBeenCalledTimes(1)
    expect(f.sent.mock.calls[0][2]).toContain('selection at Enter')
  })
  expect(f.selection).not.toHaveBeenCalled(); expect(field().value).toBe('')
  attachActiveFile.value = false
  await act(() => enterNow()); expect(f.sent).toHaveBeenCalledTimes(1)
  expect(root.textContent).not.toContain('Not sent')
})
it.each(['claude', 'codex', 'antigravity'] as const)('%s: pending operation preserves real completion menu and Stop remains independent', async engine => {
  tabs.value = tabs.peek().map(tab => ({ ...tab, engine }))
  await mount(); await type('/')
  let finish!: () => void
  const id = activeTabId.peek()!
  startDraftOperation(draftOwner(id), 'File selection', () => new Promise(resolve => { finish = () => resolve({}) }))
  await tick()
  expect(root.querySelector('.slash-autocomplete')?.classList.contains('visible')).toBe(true)
  finish(); await tick()
  expect(root.querySelector('.slash-autocomplete')?.classList.contains('visible')).toBe(true)
  await act(() => enterNow()); expect(f.sent).not.toHaveBeenCalled()
  await type('')
  startDraftOperation(draftOwner(id), 'File selection', () => new Promise(() => {}))
  await act(() => { tabPromptReady.value = new Map([[id, false]]) })
  expect(button().disabled).toBe(false)
  await act(() => button().click()); expect(f.stop).toHaveBeenCalledWith(id)
})
it('native closed chat releases owner, pending file and failed dictation without a browser connection', async () => {
  await mount()
  const owner = draftOwner(activeTabId.peek()!)
  const failed = startDraftOperation(owner, 'Voice transcription', async () => { throw new Error('offline') })
  await failed.done
  const pending = startDraftOperation(owner, 'File selection', () => new Promise(() => {}))
  await act(() => { tabs.value = []; activeTabId.value = null; boundTabId.value = null })
  await tick()
  expect(ownsDraft(owner)).toBe(false)
  expect(draftOperations.peek()).not.toContain(failed)
  expect(draftOperations.peek()).not.toContain(pending)
})

for (const engine of ['claude', 'codex', 'antigravity'] as const) {
  it(`${engine}: Stop survives a ready file and a second real file upload`, async () => {
    tabs.value = tabs.peek().map(tab => ({ ...tab, engine }))
    await mount()
    const id = activeTabId.peek()!
    let finish!: (path: string) => void
    const saveDroppedFile = vi.fn().mockResolvedValueOnce('/ready.txt').mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const files = ['ready.txt', 'loading.txt'].map(name => ({ name, type: 'text/plain', arrayBuffer: async () => new ArrayBuffer(1) }) as File)
    await act(() => attachFiles({ saveDroppedFile } as unknown as KaminBridgeApi, files))
    await tick()
    expect(saveDroppedFile).toHaveBeenCalledTimes(2)
    expect(pendingAttachments.peek()).toHaveLength(1)
    expect(draftOperations.peek().filter(op => op.owner.tabId === id)).toHaveLength(1)
    await act(() => { tabPromptReady.value = new Map([[id, false]]) })
    expect(button().getAttribute('aria-label')).toBe('Stop')
    expect(button().disabled).toBe(false)
    await act(() => button().click())
    expect(f.stop).toHaveBeenCalledWith(id); expect(f.sent).not.toHaveBeenCalled()
    finish('/loading.txt'); await tick()
  })

  it(`${engine}: operation type owns the reason, regardless of filename`, async () => {
    tabs.value = tabs.peek().map(tab => ({ ...tab, engine }))
    await mount(); await type('message')
    for (const [kind, label, reason] of [
      ['file', 'transcript-invoice.txt', 'Attaching file…'],
      ['file-picker', 'File selection', 'Choosing file…'],
      ['microphone', 'Dictation', 'Requesting microphone access…'],
      ['recording', 'Dictation', 'Recording…'],
      ['transcribing', 'Dictation', 'Transcribing…'],
    ] as const) {
      const op = startDraftOperation(draftOwner(activeTabId.peek()!), label, () => new Promise(() => {}), kind)
      await tick()
      expect(root.querySelector('.draft-operations > span')?.textContent).toBe(reason)
      expect(button().disabled).toBe(true)
      await act(() => enterNow()); expect(field().value).toBe('message')
      op.discard(); await tick()
    }
  })

  it(`${engine}: background dictation appends to rejected text restored in storage`, async () => {
    const id = activeTabId.peek()!, other = id + '-other'
    tabs.value = [...tabs.peek().map(tab => ({ ...tab, engine })), { id: other, status: 'connected', engine } as TabInfo]
    await mount(); await type('original')
    const owner = draftOwner(id)
    let finish!: () => void
    startDraftOperation(owner, 'Dictation', () => new Promise(resolve => { finish = () => resolve({ text: 'dictated' }) }))
    await act(() => { activeTabId.value = other; boundTabId.value = other })
    await tick(); await type('other draft')
    returnToDraft(id, `submission:${id}:restore`, { text: 'rejected', attachments: [] })
    expect(storage.getItem('input-draft:' + id)).toBe('rejected\noriginal')
    finish(); await tick(); flushOwnedDraft(owner)
    expect(field().value).toBe('other draft')
    await act(() => { activeTabId.value = id; boundTabId.value = id })
    await tick()
    expect(field().value).toBe('rejected\noriginal dictated')
  })

  it(`${engine}: sending removes empty native draft keys`, async () => {
    tabs.value = tabs.peek().map(tab => ({ ...tab, engine }))
    await mount(); await type('send me')
    const id = activeTabId.peek()!
    flushOwnedDraft(draftOwner(id))
    expect(storage.getItem('input-draft:' + id)).toBe('send me')
    await act(() => enterNow()); flushOwnedDraft(draftOwner(id))
    expect(f.sent).toHaveBeenCalledOnce()
    expect(storage.getItem('input-draft:' + id)).toBeNull()
    expect(storage.getItem('input-attachments:' + id)).toBeNull()
  })

  it(`${engine}: empty disconnected Enter stays silent`, async () => {
    tabs.value = tabs.peek().map(tab => ({ ...tab, engine, status: 'disconnected' }))
    await mount()
    const before = toasts.peek()
    await act(() => enterNow())
    expect(toasts.peek()).toBe(before); expect(f.sent).not.toHaveBeenCalled()
    await type('real message'); await act(() => enterNow())
    expect(toasts.peek()).not.toBe(before)
  })

  it.each(['prefix', 'prefix ', 'prefix\n', ''])(`${engine}: dictation uses one word separator after %j`, async prefix => {
    tabs.value = tabs.peek().map(tab => ({ ...tab, engine }))
    await mount(); await type(prefix)
    const op = startDraftOperation(draftOwner(activeTabId.peek()!), 'Dictation', async () => ({ text: 'words' }))
    await op.done; await tick()
    expect(field().value).toBe(prefix + (prefix && !/\s$/.test(prefix) ? ' ' : '') + 'words')
  })
}
