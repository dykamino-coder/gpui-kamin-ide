// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { InputDraftPort } from '../../lib/input-draft-port'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

const disk = vi.hoisted(() => ({
  port: undefined as InputDraftPort | undefined,
  storage: new Map<string, string>(),
  persist: vi.fn(),
}))
vi.mock('../../lib/storage', () => ({ storage: { batch: (apply: () => void) => apply(),
  getItem: (key: string) => disk.storage.get(key) ?? null,
  setItem: (key: string, value: string) => { disk.storage.set(key, value); disk.persist(key, value) },
  removeItem: (key: string) => disk.storage.delete(key),
} }))
vi.mock('../../lib/input-draft-port', async original => ({ ...await original<object>(), inputDraftPort: () => disk.port }))
vi.mock('./useAutoFocusOnTabSwitch', () => ({ useAutoFocusOnTabSwitch() {} }))
vi.mock('./useAppendToInputBridge', () => ({ useAppendToInputBridge() {} }))

import { bridge, enter, f, field, mount, openTab, root, tick, type } from './input-bar.test-support'
import { InputBar } from './InputBar'
import { NavigationPanel } from '../jsonl-viewer/NavigationPanel'
import type { NavigationPanel as Panel } from '@kamin/bridge-submissions/navigation'
import { engineAuth } from '../../signals/agent'
import { activeTabId, tabs } from '../../signals/tabs'
import { tabPromptReady } from '../../signals/connection'
import { boundTabId } from '../../signals/session-binding'
import { modelMenuRequest, pendingAttachments } from '../../signals/ui'
import { attachActiveFile } from '../../signals/file-viewer'
import { draftOwner, draftOperations, draftValue, ownsDraft, startDraftOperation } from '../../lib/draft-owner'

const host = { retryStoredConversation: vi.fn(), requestEngineModels: vi.fn(), openExternal: vi.fn() }
Object.assign(bridge, host, { getConfig: async () => ({ serverUrl: 'wss://bridge.example.test/ws/session' }) })

async function select(id: string) { await act(() => { activeTabId.value = id; boundTabId.value = id }) }
const file = (name: string) => ({ path: '/' + name, name, ext: 'txt' })
beforeEach(() => {
  disk.port = undefined; disk.storage.clear(); disk.persist.mockClear()
  attachActiveFile.value = false
  openTab('mounted', {}, ['-b'])
})
afterEach(() => {
  for (const op of draftOperations.peek()) op.discard()
  vi.useRealTimers()
})

it('shows a refusal on mount, opens the model menu and retries without losing a draft', async () => {
  const id = activeTabId.peek()!
  tabs.value = [{ ...tabs.peek()[0]!, status: 'error', error: 'Claude is not signed in on this Bridge server.' }]
  await mount()
  const notice = root.querySelector('.engine-refusal')!
  expect(notice.textContent).toContain('Claude is signed out')
  await type('keep this')
  await enter()
  expect(f.sent).not.toHaveBeenCalled()
  const [dashboard, choose, retry] = notice.querySelectorAll('button')
  dashboard!.click()
  await tick()
  expect(host.openExternal).toHaveBeenCalledWith('https://bridge.example.test/ui')
  choose!.click()
  expect(modelMenuRequest.peek()).not.toBeNull()
  modelMenuRequest.value = null
  retry!.click()
  expect(host.retryStoredConversation).toHaveBeenCalledWith(id)
  await act(() => { tabs.value = [{ ...tabs.peek()[0]!, status: 'connected', engine: 'codex' }] })
  expect(root.querySelector('.engine-refusal')).toBeNull()
  expect(field().value).toBe('keep this')
})

it('opens the keyboard picker from the real composer before passive effects, navigates and returns focus', async () => {
  tabs.value = tabs.peek().map((tab) => ({ ...tab, engine: 'codex' }))
  let panel: Panel | undefined
  const view = () => (
    <>
      <InputBar />
      {panel && <NavigationPanel panel={panel} />}
    </>
  )
  await act(() => render(view(), root))
  await tick()
  const key = (value: string) =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: value,
        bubbles: true,
        cancelable: true,
      }),
    )
  for (const finish of ['Enter', 'Escape']) {
    field().focus()
    await type('/rewind')
    await enter()
    await tick()
    expect(f.sent).toHaveBeenLastCalledWith(bridge, activeTabId.peek(), '/rewind', false)
    panel = {
      id: 'picker-' + finish,
      title: 'Choose',
      detail: 'Boundary',
      choices: [
        { label: 'first', command: '/rewind pick first' },
        { label: 'middle', command: '/rewind pick middle' },
      ],
      cancel: '/rewind cancel picker',
    }
    // Real server responses commit outside act; a hidden window may not paint.
    vi.stubGlobal('requestAnimationFrame', () => 1)
    render(view(), root)
    const buttons = root.querySelectorAll('[role=group] button')
    expect(document.activeElement).toBe(buttons[0])
    key('ArrowDown')
    expect(document.activeElement).toBe(buttons[1])
    key('ArrowUp')
    expect(document.activeElement).toBe(buttons[0])
    key('ArrowDown')
    f.sent.mockClear()
    // jsdom dispatches the key but omits the button's native activation.
    const activate = key(finish)
    expect(activate).toBe(finish === 'Enter')
    if (activate) (document.activeElement as HTMLButtonElement).click()
    expect(f.sent).toHaveBeenCalledExactlyOnceWith(
      bridge,
      activeTabId.peek(),
      finish === 'Enter' ? '/rewind pick middle' : '/rewind cancel picker',
    )
    panel = undefined
    render(view(), root)
    expect(document.activeElement).toBe(field())
    f.sent.mockClear()
  }
})

it('A3 clears the whole projection while B loads; B2 remounts a loaded conflicting draft', async () => {
  const callbacks = new Map<string, (value: WorkspaceDraft) => void>()
  let ready = true
  disk.port = { ready: () => ready, watch(id, apply) { callbacks.set(id, apply); return () => callbacks.delete(id) }, save() {}, edit: vi.fn() }
  await mount()
  const a = activeTabId.peek()!
  await act(() => callbacks.get(a)!({ text: 'local A', attachments: [file('A.txt')] }))
  ready = false; await select(a + '-b')
  expect(field().value).toBe('')
  expect(pendingAttachments.peek()).toEqual([])
  await select(a)
  expect(field().value).toBe('local A'); expect(field().readOnly).toBe(false)
})

it('B2 restores a loaded local conflict after visiting another loaded tab', async () => {
  let ready = true
  disk.port = { ready: () => ready, watch(id, apply) { apply({ text: 'local ' + id, attachments: [] }); return () => {} }, save() {}, edit: vi.fn() }
  await mount()
  const a = activeTabId.peek()!
  ready = false; await select(a + '-b'); await select(a)
  expect(field().value).toBe('local ' + a)
  expect(field().readOnly).toBe(false)
})


it('A5 waits 400 ms before writing native text storage', async () => {
  await mount(); vi.useFakeTimers(); disk.persist.mockClear()
  await type('one edit')
  const saves = () => disk.persist.mock.calls.filter(call => call[0].startsWith('input-draft:'))
  expect(saves()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(399); expect(saves()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1); expect(saves()).toHaveLength(1)
})

it('A5 handles one physical input once and debounces native persistence for 400 ms', async () => {
  await mount(); vi.useFakeTimers(); disk.persist.mockClear()
  const input = vi.fn(); field().addEventListener('input', input)
  await type('a'); await type('ab')
  expect(input).toHaveBeenCalledTimes(2)
  const saves = () => disk.persist.mock.calls.filter(call => call[0].startsWith('input-draft:'))
  expect(saves()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(399); expect(saves()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(saves()).toHaveLength(1)
})



it('round3 A5 postpones each native write until 400 ms after the final key', async () => {
  await mount(); vi.useFakeTimers(); disk.persist.mockClear()
  for (const text of ['a', 'ab', 'abc', 'abcd']) {
    await type(text)
    await vi.advanceTimersByTimeAsync(300)
    expect(disk.persist.mock.calls.filter(call => call[0].startsWith('input-draft:'))).toHaveLength(0)
  }
  await vi.advanceTimersByTimeAsync(100)
  expect(disk.persist.mock.calls.filter(call => call[0].startsWith('input-draft:'))).toEqual([['input-draft:' + activeTabId.peek(), 'abcd']])
})



// 200 full type/send renders: their duration is the machine's load, so no
// wall-clock limit (the outcome is asserted, not the time).
it('round3 A6 releases all 200 sent owners and ignores their late results', { timeout: 0 }, async () => {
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
  expect(draftOperations.peek().filter(op => op.owner.tabId === id)).toEqual([])
})


it('round3 B3 removes a background restored rejected draft without resurrecting it on remount', async () => {
  await mount()
  const id = activeTabId.peek()!
  await select(id + '-b')
  disk.storage.set('input-draft:' + id, 'rejected outside the mounted input')
  await select(id); expect(field().value).toContain('rejected')
  await type(''); await select(id + '-b'); await select(id)
  expect(field().value).toBe('')
})

it('B7 ignores corrupt legacy cache when a host draft port is available', async () => {
  disk.storage.set('input-attachments:' + activeTabId.peek(), '{')
  disk.port = { ready: () => true, watch(_id, apply) { apply({ text: 'host draft', attachments: [] }); return () => {} }, save() {}, edit: vi.fn() }
  await mount()
  expect(field().value).toBe('host draft')
})

it('B7 restores native text and reports corrupt attachment cache', async () => {
  disk.storage.set('input-attachments:' + activeTabId.peek(), '{')
  disk.storage.set('input-draft:' + activeTabId.peek(), 'native text')
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await mount()
    expect(field().value).toBe('native text')
    expect(pendingAttachments.peek()).toEqual([])
    expect(warning).toHaveBeenCalled()
  } finally { warning.mockRestore() }
})

it('a running chat of a signed-out engine keeps its Stop and its draft, and sends nothing', async () => {
  const id = activeTabId.peek()!
  tabPromptReady.value = new Map([[id, false]])
  engineAuth.value = { claude: { loggedIn: false, engineRefusal: 'sign-in', reason: 'Claude is not signed in.' } } as never
  try {
    host.retryStoredConversation.mockClear()
    await mount()
    expect(root.querySelector('.engine-refusal')!.textContent).toContain('Claude is signed out')
    root.querySelector<HTMLButtonElement>('.send-btn-stop')!.click()
    expect(f.stop).toHaveBeenCalled()
    await act(() => { tabPromptReady.value = new Map([[id, true]]) })
    await type('keep this')
    await enter()
    expect(f.sent).not.toHaveBeenCalled()
    root.querySelector<HTMLButtonElement>('.engine-retry')!.click()
    expect(host.requestEngineModels).toHaveBeenCalledWith(id, 'claude', true)
    expect(host.retryStoredConversation).not.toHaveBeenCalled()
    await act(() => { engineAuth.value = { claude: { loggedIn: true, reason: null } } as never })
    expect(root.querySelector('.engine-refusal')).toBeNull()
    expect(field().value).toBe('keep this')
  } finally { engineAuth.value = null }
})
