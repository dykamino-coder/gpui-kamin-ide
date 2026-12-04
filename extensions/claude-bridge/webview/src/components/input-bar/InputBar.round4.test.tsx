// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ sent: vi.fn(), stop: vi.fn(), selection: vi.fn() }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ getConfig: async () => ({}), listSkills: async () => [], interruptSession: f.stop, getEditorSelection: f.selection }) }))
vi.mock('../../lib/send-message', () => ({ sendMessageToTab: (...args: unknown[]) => f.sent(...args) }))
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
import { attachActiveFile, activeSelectionByTab } from '../../signals/file-viewer'
import { draftOperations, draftOwner, ownsDraft, startDraftOperation } from '../../lib/draft-owner'
import type { TabInfo } from '../../../shared/types'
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
    startDraftOperation(draftOwner(id), label, () => new Promise(resolve => { finish = () => resolve({}) }))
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
  activeSelectionByTab.value = new Map([[id, { path: '/now.ts', startLine: 1, endLine: 1, text: 'selection at Enter' }]])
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
