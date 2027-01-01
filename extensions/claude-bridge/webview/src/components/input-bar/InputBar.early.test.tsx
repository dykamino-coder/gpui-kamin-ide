// @vitest-environment jsdom
// The person types before the stored draft of the chat has come from the host.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { signal } from '@preact/signals'
import type { InputDraftPort } from '../../lib/input-draft-port'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

const f = vi.hoisted(() => ({
  port: undefined as InputDraftPort | undefined, sent: vi.fn(),
  bridge: { getConfig: async () => ({}), listSkills: async () => [], getEditorSelection: async () => null },
}))
vi.mock('../../lib/storage', () => ({ storage: { batch: (apply: () => void) => apply(), getItem: () => null, setItem() {}, removeItem() {} } }))
vi.mock('../../lib/input-draft-port', () => ({ inputDraftPort: () => f.port }))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => f.bridge }))
vi.mock('../../lib/send-message', () => ({ sendMessageToTab: (...args: unknown[]) => f.sent(...args), rememberOriginal: vi.fn() }))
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
import { attachActiveFile } from '../../signals/file-viewer'
import type { TabInfo } from '@kamin/bridge-contracts/types'

let root: HTMLDivElement
let serial = 0
let a = '', b = ''
const loaded = signal<ReadonlySet<string>>(new Set())
const stored = new Map<string, (value: WorkspaceDraft) => void>()
const save = vi.fn()
const tick = async () => { await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }) }
const field = () => root.querySelector('textarea')!
const fire = (event: Event) => act(() => { field().dispatchEvent(event) })
async function type(text: string) { field().value = text; await fire(new Event('input', { bubbles: true })) }
const enter = () => fire(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
const select = (id: string) => act(() => { activeTabId.value = id; boundTabId.value = id })
async function arrives(id: string, text: string, attachments: WorkspaceDraft['attachments'] = []) {
  await act(() => { loaded.value = new Set([...loaded.peek(), id]); stored.get(id)!({ text, attachments }) })
  await tick()
}
const shot = { path: '/shot.png', name: 'shot.png', ext: 'png' }

beforeEach(async () => {
  root = document.createElement('div'); document.body.append(root)
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { fn(0); return 1 })
  f.sent.mockClear(); save.mockClear(); stored.clear(); loaded.value = new Set(); attachActiveFile.value = false
  a = `early-${++serial}`; b = a + '-b'
  tabs.value = [a, b].map(id => ({ id, status: 'connected', engine: 'claude' }) as TabInfo)
  tabPromptReady.value = new Map([a, b].map(id => [id, true]))
  activeTabId.value = a; boundTabId.value = a
  f.port = { ready: id => loaded.value.has(id), save, edit: vi.fn(),
    watch(id, apply) { stored.set(id, apply); return () => stored.delete(id) } }
  await act(() => render(<InputBar />, root)); await tick()
})
afterEach(async () => { await act(() => render(null, root)); root.remove(); vi.unstubAllGlobals() })

it('keeps the sync warning above the same draft throughout a retry', async () => {
  await type('draft')
  const tab = tabs.peek()[0]!
  const workspaceSyncWait = 'Check file access. Retrying automatically.'
  const notice = () => root.querySelector('.workspace-sync-notice')
  for (const state of [{ status: 'connected' }, { status: 'connecting', nextRetryAt: Date.now() + 1000 },
    { status: 'connecting' }, { status: 'connected' }] as const) {
    await act(() => { tabs.value = [{ ...tab, ...state, workspaceSyncWait, workspaceSyncFailed: true }] })
    expect(notice()?.textContent).toContain(workspaceSyncWait)
    expect(field().value).toBe('draft')
  }
  await act(() => { tabs.value = [tab] })
  expect(notice()).toBeNull()
})

it('puts it behind the stored text, also when the person goes on to another chat', async () => {
  await type('words')
  expect(field().readOnly).toBe(false)
  await select(b)
  expect(field().value).toBe('')
  await type('other')
  await arrives(b, 'stored ')
  expect(field().value).toBe('stored other')
  expect(save).toHaveBeenLastCalledWith(b, { text: 'stored other', attachments: [] })
  await arrives(a, 'left ')
  expect(field().value).toBe('stored other')
  expect(save).toHaveBeenLastCalledWith(a, { text: 'left words', attachments: [] })
  await select(a)
  expect(field().value).toBe('left words')
})

it('leaves the caret where the person types', async () => {
  await type('wrds')
  field().setSelectionRange(1, 1)
  await arrives(a, 'stored ')
  expect(field().value).toBe('stored wrds')
  expect(field().selectionStart).toBe('stored w'.length)
})

it('keeps the attachments of the stored draft', async () => {
  await type('look')
  await arrives(a, '', [shot])
  expect(field().value).toBe('look')
  expect(pendingAttachments.peek()).toEqual([shot])
  expect(save).toHaveBeenLastCalledWith(a, { text: 'look', attachments: [shot] })
})

it('does not break off a word that is being composed', async () => {
  await type('n')
  await fire(new CompositionEvent('compositionstart', { bubbles: true }))
  await type('に')
  await arrives(a, 'stored ')
  expect(field().value).toBe('に')
  await type('日')
  await fire(new CompositionEvent('compositionend', { bubbles: true }))
  await tick()
  expect(field().value).toBe('stored 日')
  expect(save).toHaveBeenLastCalledWith(a, { text: 'stored 日', attachments: [] })
})

it('sends a message entered before an empty draft has come, once', async () => {
  await type('go')
  await enter()
  expect(f.sent).not.toHaveBeenCalled()
  await arrives(a, '')
  expect(f.sent).toHaveBeenCalledOnce()
  expect(f.sent.mock.calls[0]).toContain('go')
  expect(field().value).toBe('')
})

it.each([['a text', 'stored ', []], ['only a file', '', [shot]]] as const)(
  'sends nothing by itself when the stored draft holds %s', async (_, text, files) => {
    await type('go')
    await enter()
    await arrives(a, text, [...files])
    expect(f.sent).not.toHaveBeenCalled()
    expect(field().value).toBe(text + 'go')
    expect(pendingAttachments.peek()).toEqual(files)
  })

it('looks unavailable only where Send does not take the message', async () => {
  const pale = () => root.querySelector('#input-bar')!.classList.contains('disabled')
  const tab = tabs.peek()[0]!
  const as = async (state: Partial<TabInfo>) => { await act(() => { tabs.value = [{ ...tab, ...state }, tabs.peek()[1]!] }); await tick() }
  // The stored draft is still on its way: Enter is held and goes by itself.
  expect(pale()).toBe(false)
  await arrives(a, '')
  for (const open of [{ status: 'connected' }, { status: 'connecting' },
    { status: 'disconnected', manuallyDisconnected: true }, { status: 'disconnected', dormant: true }] as const) {
    await as(open)
    expect(pale()).toBe(false)
  }
  for (const closed of [{ status: 'disconnected' }, { status: 'error', error: 'refused' },
    { status: 'error', resumeNotFound: true }] as const) {
    await as(closed)
    expect(pale()).toBe(true)
  }
})
