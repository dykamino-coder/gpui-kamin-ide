// @vitest-environment jsdom
// The person types before the stored draft of the chat has come from the host.
import { act } from 'preact/test-utils'
import { beforeEach, expect, it, vi } from 'vitest'
import { signal } from '@preact/signals'
import type { InputDraftPort } from '../../lib/input-draft-port'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

const draft = vi.hoisted(() => ({ port: undefined as InputDraftPort | undefined }))
vi.mock('../../lib/storage', () => ({ storage: { batch: (apply: () => void) => apply(), getItem: () => null, setItem() {}, removeItem() {} } }))
vi.mock('../../lib/input-draft-port', async original => ({ ...await original<object>(), inputDraftPort: () => draft.port }))
vi.mock('./useAutoFocusOnTabSwitch', () => ({ useAutoFocusOnTabSwitch() {} }))
vi.mock('./useAppendToInputBridge', () => ({ useAppendToInputBridge() {} }))

import { enter, f, field, mount, openTab, root, tick, type } from './input-bar.test-support'
import { activeTabId, tabs } from '../../signals/tabs'
import { boundTabId } from '../../signals/session-binding'
import { pendingAttachments } from '../../signals/ui'
import { attachActiveFile } from '../../signals/file-viewer'
import type { TabInfo } from '@kamin/bridge-contracts/types'

let a = '', b = ''
const loaded = signal<ReadonlySet<string>>(new Set())
const stored = new Map<string, (value: WorkspaceDraft) => void>()
const save = vi.fn()
const fire = (event: Event) => act(() => { field().dispatchEvent(event) })
const select = (id: string) => act(() => { activeTabId.value = id; boundTabId.value = id })
async function arrives(id: string, text: string, attachments: WorkspaceDraft['attachments'] = []) {
  await act(() => { loaded.value = new Set([...loaded.peek(), id]); stored.get(id)!({ text, attachments }) })
  await tick()
}
const shot = { path: '/shot.png', name: 'shot.png', ext: 'png' }

beforeEach(async () => {
  save.mockClear(); stored.clear(); loaded.value = new Set(); attachActiveFile.value = false
  a = openTab('early', {}, ['-b']); b = a + '-b'
  draft.port = { ready: id => loaded.value.has(id), save, edit: vi.fn(),
    watch(id, apply) { stored.set(id, apply); return () => stored.delete(id) } }
  await mount()
})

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
