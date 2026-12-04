// @vitest-environment jsdom
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { InputDraftPort } from '../../lib/input-draft-port'
import type { WorkspaceDraft } from '../../../shared/workspace-draft'

const f = vi.hoisted(() => ({
  port: undefined as InputDraftPort | undefined,
  storage: new Map<string, string>(),
  persist: vi.fn(), sent: vi.fn(), selection: vi.fn(), stop: vi.fn(),
  bridge: { getConfig: async () => ({}), listSkills: async () => [] },
}))
vi.mock('../../lib/storage', () => ({ storage: {
  getItem: (key: string) => f.storage.get(key) ?? null,
  setItem: (key: string, value: string) => { f.storage.set(key, value); f.persist(key, value) },
} }))
vi.mock('../../lib/input-draft-port', () => ({ inputDraftPort: () => f.port }))
const bridge = { ...f.bridge, getEditorSelection: f.selection, interruptSession: f.stop }
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))
vi.mock('../../lib/send-message', () => ({ sendMessageToTab: (...args: unknown[]) => f.sent(...args) }))
vi.mock('../../hooks/useInputHistory', () => ({ useInputHistory: () => ({ push() {}, reset() {} }) }))
vi.mock('../../hooks/useClipboardPaste', () => ({ useClipboardPaste: () => ({ onPaste() {} }) }))
vi.mock('../../hooks/useVoiceInput', () => ({ useVoiceInput: () => [{}, { setVisible() {} }] }))
vi.mock('./useAutoFocusOnTabSwitch', () => ({ useAutoFocusOnTabSwitch() {} }))
vi.mock('./useAppendToInputBridge', () => ({ useAppendToInputBridge() {} }))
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
import { pendingAttachments } from '../../signals/ui'
import { attachActiveFile, activeSelectionByTab } from '../../signals/file-viewer'
import { draftOwner, draftOperations, draftValue, ownsDraft, outgoingDrafts, retainOwnedDrafts, startDraftOperation } from '../../lib/draft-owner'
import type { TabInfo } from '../../../shared/types'

let root: HTMLDivElement
let serial = 0
const tick = async () => { await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }) }
const field = () => root.querySelector('textarea')!
async function type(text: string) {
  await act(() => { field().value = text; field().dispatchEvent(new Event('input', { bubbles: true })) })
}
async function enter() {
  await act(() => { field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
}
async function select(id: string) { await act(() => { activeTabId.value = id; boundTabId.value = id }) }
const file = (name: string) => ({ path: '/' + name, name, ext: 'txt' })
beforeEach(async () => {
  root = document.createElement('div'); document.body.append(root)
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { fn(0); return 1 })
  f.port = undefined; f.storage.clear(); f.persist.mockClear(); f.sent.mockClear(); f.stop.mockClear()
  f.selection.mockReset().mockResolvedValue(null); attachActiveFile.value = false
  const id = `mounted-${++serial}`
  tabs.value = [id, id + '-b'].map(id => ({ id, status: 'connected', engine: 'claude' }) as TabInfo)
  tabPromptReady.value = new Map(tabs.value.map(t => [t.id, true]))
  activeTabId.value = id
  boundTabId.value = id
})
afterEach(async () => {
  await act(() => render(null, root)); root.remove()
  for (const op of draftOperations.peek()) op.discard()
  vi.useRealTimers(); vi.unstubAllGlobals()
})
async function mount() { await act(() => render(<InputBar />, root)); await tick() }

it('A1 freezes text and operations at Enter; later text and files stay in the next draft', async () => {
  await mount(); await type('send this')
  const owner = draftOwner(activeTabId.peek()!)
  let finish!: (result: { attachments: ReturnType<typeof file>[] }) => void
  startDraftOperation(owner, 'slow', () => new Promise(resolve => { finish = resolve }))
  await enter(); await type('next message')
  let finishNext!: (result: { attachments: ReturnType<typeof file>[] }) => void
  const nextOwner = draftOwner(owner.tabId)
  const next = startDraftOperation(nextOwner, 'next', () => new Promise(resolve => { finishNext = resolve }))
  finish({ attachments: [file('first.txt')] }); await tick()
  expect(f.sent.mock.calls[0]?.slice(1)).toEqual([owner.tabId, 'send this\n/first.txt'])
  expect(field().value).toBe('next message')
  expect(draftOperations.peek()).toContain(next)
  finishNext({ attachments: [file('next.txt')] }); await tick()
  expect(draftValue(nextOwner)).toEqual({ text: 'next message', attachments: [file('next.txt')] })
})

it('A1 preserves files added during selection lookup and B1 rechecks the live send gate', async () => {
  let ready = true
  f.port = { ready: () => ready, watch(_id, apply) { apply({ text: '', attachments: [] }); return () => {} }, save() {} }
  await mount(); await type('send this'); attachActiveFile.value = true
  let selection!: (value: null) => void
  f.selection.mockImplementation(() => new Promise(resolve => { selection = resolve }))
  await enter(); await type('next')
  const owner = draftOwner(activeTabId.peek()!)
  let finish!: (result: { attachments: ReturnType<typeof file>[] }) => void
  const next = startDraftOperation(owner, 'next', () => new Promise(resolve => { finish = resolve }))
  ready = false; selection(null); await tick()
  expect(f.sent).not.toHaveBeenCalled()
  expect(field().value).toBe('next')
  expect(root.textContent).toContain('send this')
  expect(root.textContent).toContain('Restore to input')
  expect(draftOperations.peek()).toContain(next)
  finish({ attachments: [file('next.txt')] }); await tick()
  expect(pendingAttachments.peek()).toEqual([file('next.txt')])
})

it.each(['attachment', 'selection'])('B1 blocks a stale send gate after awaiting %s without intervening edits', async phase => {
  let ready = true
  f.port = { ready: () => ready, watch(_id, apply) { apply({ text: '', attachments: [] }); return () => {} }, save() {} }
  await mount(); await type('unchanged message')
  let finish!: () => void
  if (phase === 'attachment') {
    startDraftOperation(draftOwner(activeTabId.peek()!), 'slow', () => new Promise(resolve => { finish = () => resolve({ attachments: [file('first.txt')] }) }))
  } else {
    attachActiveFile.value = true
    f.selection.mockImplementation(() => new Promise(resolve => { finish = () => resolve(null) }))
  }
  await enter()
  ready = false; finish(); await tick()
  expect(f.sent).not.toHaveBeenCalled()
  expect(field().value).toBe('unchanged message')
})

it('A3 clears the whole projection while B loads; B2 remounts a loaded conflicting draft', async () => {
  const callbacks = new Map<string, (value: WorkspaceDraft) => void>()
  let ready = true
  f.port = { ready: () => ready, watch(id, apply) { callbacks.set(id, apply); return () => callbacks.delete(id) }, save() {} }
  await mount()
  const a = activeTabId.peek()!
  await act(() => callbacks.get(a)!({ text: 'local A', attachments: [file('A.txt')] }))
  ready = false; await select(a + '-b')
  expect(field().value).toBe(''); expect(field().readOnly).toBe(true)
  expect(pendingAttachments.peek()).toEqual([])
  await select(a)
  expect(field().value).toBe('local A'); expect(field().readOnly).toBe(false)
})

it('B2 restores a loaded local conflict after visiting another loaded tab', async () => {
  let ready = true
  f.port = { ready: () => ready, watch(id, apply) { apply({ text: 'local ' + id, attachments: [] }); return () => {} }, save() {} }
  await mount()
  const a = activeTabId.peek()!
  ready = false; await select(a + '-b'); await select(a)
  expect(field().value).toBe('local ' + a)
  expect(field().readOnly).toBe(false)
})

it('A1 sends the Enter snapshot after selection lookup and retains a later file', async () => {
  await mount(); await type('first'); attachActiveFile.value = true
  let selection!: (value: null) => void
  f.selection.mockImplementation(() => new Promise(resolve => { selection = resolve }))
  await enter(); await type('second')
  const owner = draftOwner(activeTabId.peek()!)
  let finish!: (result: { attachments: ReturnType<typeof file>[] }) => void
  const next = startDraftOperation(owner, 'later file', () => new Promise(resolve => { finish = resolve }))
  selection(null); await tick()
  expect(f.sent.mock.calls[0]?.slice(1)).toEqual([owner.tabId, 'first'])
  expect(field().value).toBe('second'); expect(draftOperations.peek()).toContain(next)
  finish({ attachments: [file('later.txt')] }); await tick()
  expect(draftValue(owner)).toEqual({ text: 'second', attachments: [file('later.txt')] })
})

it('A5 waits 400 ms before writing native text storage', async () => {
  await mount(); vi.useFakeTimers(); f.persist.mockClear()
  await type('one edit')
  const saves = () => f.persist.mock.calls.filter(call => call[0].startsWith('input-draft:'))
  expect(saves()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(399); expect(saves()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1); expect(saves()).toHaveLength(1)
})

it('A5 handles one physical input once and debounces native persistence for 400 ms', async () => {
  await mount(); vi.useFakeTimers(); f.persist.mockClear()
  const input = vi.fn(); field().addEventListener('input', input)
  await type('a'); await type('ab')
  expect(input).toHaveBeenCalledTimes(2)
  const saves = () => f.persist.mock.calls.filter(call => call[0].startsWith('input-draft:'))
  expect(saves()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(399); expect(saves()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(saves()).toHaveLength(1)
})

it.each(['claude', 'codex', 'antigravity'] as const)('round3 %s: Enter captures context and queues every subsequent message in order', async engine => {
  tabs.value = tabs.peek().map(tab => ({ ...tab, engine }))
  await mount(); await type('first')
  const id = activeTabId.peek()!
  attachActiveFile.value = true
  activeSelectionByTab.value = new Map([[id, { path: '/enter.ts', startLine: 1, endLine: 1, text: 'enter selection' }]])
  let finish!: () => void
  startDraftOperation(draftOwner(id), 'slow', () => new Promise(resolve => { finish = () => resolve({ attachments: [file('first.txt')] }) }))
  await enter()
  expect(field().value).toBe('')
  expect(f.selection).toHaveBeenCalledTimes(1)
  activeSelectionByTab.value = new Map([[id, { path: '/later.ts', startLine: 2, endLine: 2, text: 'later selection' }]])
  attachActiveFile.value = false
  await type('second'); await enter(); await type('third')
  expect(f.sent).not.toHaveBeenCalled()
  finish(); await tick()
  expect(f.sent.mock.calls.map(call => call[2])).toHaveLength(2)
  expect(f.sent.mock.calls[0][2]).toContain('enter selection')
  expect(f.sent.mock.calls[0][2]).not.toContain('later selection')
  expect(f.sent.mock.calls[1][2]).toBe('second')
  expect(field().value).toBe('third')
})

it.each(['claude', 'codex', 'antigravity'] as const)('round3 %s: completing preparation preserves the next real completion menu and Stop', async engine => {
  tabs.value = tabs.peek().map(tab => ({ ...tab, engine }))
  await mount(); await type('first')
  const id = activeTabId.peek()!
  let finish!: () => void
  startDraftOperation(draftOwner(id), 'slow', () => new Promise(resolve => { finish = () => resolve({}) }))
  await enter()
  await act(() => { tabPromptReady.value = new Map([[id, false]]) })
  await act(() => (root.querySelector('.send-btn') as HTMLButtonElement)?.click())
  // Clicking the visible Stop is independent of the pending preparation.
  expect(f.stop).toHaveBeenCalledWith(id)
  await type('/')
  expect(root.querySelector('.slash-autocomplete')?.classList.contains('visible')).toBe(true)
  finish(); await tick()
  expect(root.querySelector('.slash-autocomplete')?.classList.contains('visible')).toBe(true)
  await enter()
  expect(f.sent).toHaveBeenCalledTimes(1)
  expect(field().value.length).toBeGreaterThan(1)
  tabPromptReady.value = new Map([[id, true]])
})

it('round3 A5 postpones each native write until 400 ms after the final key', async () => {
  await mount(); vi.useFakeTimers(); f.persist.mockClear()
  for (const text of ['a', 'ab', 'abc', 'abcd']) {
    await type(text)
    await vi.advanceTimersByTimeAsync(300)
    expect(f.persist).not.toHaveBeenCalled()
  }
  await vi.advanceTimersByTimeAsync(100)
  expect(f.persist.mock.calls.filter(call => call[0].startsWith('input-draft:'))).toEqual([['input-draft:' + activeTabId.peek(), 'abcd']])
})

it.each(['claude', 'codex', 'antigravity'] as const)('round3 %s: switching tabs and cancelling keeps both messages separate', async engine => {
  tabs.value = tabs.peek().map(tab => ({ ...tab, engine }))
  await mount(); await type('first')
  const id = activeTabId.peek()!
  let finish!: () => void
  startDraftOperation(draftOwner(id), 'slow', () => new Promise(resolve => { finish = () => resolve({ attachments: [file('first.txt')] }) }))
  await enter(); await type('second')
  await select(id + '-b'); finish(); await tick(); await select(id)
  expect(f.sent).not.toHaveBeenCalled()
  expect(field().value).toBe('second')
  const restore = [...root.querySelectorAll('button')].find(button => button.textContent === 'Restore to input')!
  expect(restore.disabled).toBe(true)
  expect(outgoingDrafts.peek().find(item => item.owner.tabId === id)?.value).toEqual({ text: 'first', attachments: [file('first.txt')] })
  await type(''); await act(() => restore.click()); await tick()
  expect(field().value).toBe('first')
  expect(pendingAttachments.peek()).toEqual([file('first.txt')])
})

it.each(['attachment', 'selection'])('round3 cancellation stops waiting for %s and the next Enter can send', async phase => {
  await mount(); await type('cancelled')
  if (phase === 'attachment') startDraftOperation(draftOwner(activeTabId.peek()!), 'slow', () => new Promise(() => {}))
  else { attachActiveFile.value = true; f.selection.mockImplementation(() => new Promise(() => {})) }
  await enter(); await type('next')
  const cancel = [...root.querySelectorAll('button')].find(button => button.textContent === 'Cancel preparation')!
  await act(() => cancel.click()); await tick()
  expect(field().value).toBe('next')
  expect(root.textContent).toContain('Restore to input')
  const discard = [...root.querySelectorAll<HTMLButtonElement>('.draft-outgoing button')].find(button => button.textContent === 'Discard')!
  await act(() => discard.click()); await tick()
  attachActiveFile.value = false
  await enter(); await tick()
  expect(f.sent.mock.calls.map(call => call[2])).toEqual(['next'])
})

it('round3 A6 releases all 200 sent owners and ignores their late results', async () => {
  await mount()
  const id = activeTabId.peek()!
  const owners = []
  for (let index = 0; index < 200; index++) {
    await type('message ' + index)
    const owner = draftOwner(id); owners.push(owner)
    const op = startDraftOperation(owner, 'file and dictation', async () => ({ text: ' voice', attachments: [file(index + '.txt')] }))
    await op.done; await enter(); await tick()
    expect(ownsDraft(owner)).toBe(false)
    expect(draftValue(owner)).toEqual({ text: '', attachments: [] })
  }
  expect(new Set(owners).size).toBe(200)
  expect(f.sent).toHaveBeenCalledTimes(200)
  expect(outgoingDrafts.peek().filter(item => item.owner.tabId === id)).toEqual([])
  expect(draftOperations.peek().filter(op => op.owner.tabId === id)).toEqual([])
})

it('round3 B1 reload recovers the first outgoing separately from the next field', async () => {
  let saved: WorkspaceDraft = { text: 'first', attachments: [file('ready.txt')] }
  f.port = { ready: () => true, watch(_id, apply) { apply(saved); return () => {} }, save(_id, value) { saved = structuredClone(value) } }
  await mount()
  startDraftOperation(draftOwner(activeTabId.peek()!), 'slow', () => new Promise(() => {}))
  await enter(); await type('second')
  expect(saved.text).toBe('second')
  expect(saved.outgoing?.map(item => [item.text, item.attachments])).toEqual([['first', [file('ready.txt')]]])
  await act(() => render(null, root)); retainOwnedDrafts([])
  const id = activeTabId.peek()! + '-reload'
  tabs.value = [{ id, status: 'connected', engine: 'claude' } as TabInfo]
  activeTabId.value = id; boundTabId.value = id; tabPromptReady.value = new Map([[id, true]])
  await mount()
  expect(field().value).toBe('second')
  expect(f.sent).not.toHaveBeenCalled()
  expect(root.textContent).toContain('first — Not sent')
  await type('')
  await act(() => [...root.querySelectorAll('button')].find(button => button.textContent === 'Restore to input')!.click())
  expect(field().value).toBe('first')
  expect(pendingAttachments.peek()).toEqual([file('ready.txt')])
})

it('round3 B3 removes a background restored rejected draft without resurrecting it on remount', async () => {
  await mount()
  const id = activeTabId.peek()!
  await select(id + '-b')
  f.storage.set('input-draft:' + id, 'rejected outside the mounted input')
  await select(id); expect(field().value).toContain('rejected')
  await type(''); await select(id + '-b'); await select(id)
  expect(field().value).toBe('')
})

it('B7 ignores corrupt legacy cache when a host draft port is available', async () => {
  f.storage.set('input-attachments:' + activeTabId.peek(), '{')
  f.port = { ready: () => true, watch(_id, apply) { apply({ text: 'host draft', attachments: [] }); return () => {} }, save() {} }
  await mount()
  expect(field().value).toBe('host draft')
})

it('B7 restores native text and reports corrupt attachment cache', async () => {
  f.storage.set('input-attachments:' + activeTabId.peek(), '{')
  f.storage.set('input-draft:' + activeTabId.peek(), 'native text')
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await mount()
    expect(field().value).toBe('native text')
    expect(pendingAttachments.peek()).toEqual([])
    expect(warning).toHaveBeenCalled()
  } finally { warning.mockRestore() }
})
