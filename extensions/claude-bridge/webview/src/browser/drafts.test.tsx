// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ listeners: new Map<string, (...args: any[]) => void>(), invoke: vi.fn() }))
vi.mock('../lib/bridge-transport', () => ({ inv: f.invoke, sub: (name: string, fn: (...args: any[]) => void) => f.listeners.set(name, fn) }))
vi.mock('../lib/webview-api', () => ({ vscodeApi: { getState: () => null, setState: vi.fn() } }))
import { connectDrafts } from './drafts'
import { bindOwnedDraft, draftOwner, draftOperations, startDraftOperation } from '../lib/draft-owner'
import { useInputDraft } from '../components/input-bar/useInputDraft'
import { tabs } from '../signals/tabs'

function RetainOwners() { useInputDraft({ tabId: undefined, textareaRef: { current: null }, setHasText() {} }); return null }
const root = document.createElement('div')
afterEach(() => { act(() => render(null, root)) })
function list(ids: string[]) {
  act(() => { tabs.value = ids.map(id => ({ id, engine: 'claude', status: 'connected' } as typeof tabs.value[number])); render(<RetainOwners />, root) })
  f.listeners.get('tab:list-changed')!(ids.map(id => ({ id })))
}

it('A4 releases the closed owner and its host watch before reconnect', async () => {
  f.invoke.mockResolvedValue({ revision: 0, value: { text: '', attachments: [] } })
  connectDrafts()
  list(['closed-chat'])
  const owner = draftOwner('closed-chat')
  const unbind = bindOwnedDraft('closed-chat', () => {})
  await Promise.resolve(); await Promise.resolve()
  list([])
  unbind()
  f.invoke.mockClear()
  f.listeners.get('bridge:reconnected')!()
  await Promise.resolve(); await Promise.resolve()
  expect(f.invoke).not.toHaveBeenCalled()
  expect(draftOwner('closed-chat')).not.toBe(owner)
})

it('round3 B2 closing a tab releases failed file tasks and the host watch before reconnect', async () => {
  f.invoke.mockResolvedValue({ revision: 0, value: { text: '', attachments: [] } })
  connectDrafts()
  list(['failed-closed-chat'])
  const owner = draftOwner('failed-closed-chat')
  const unbind = bindOwnedDraft(owner.tabId, () => {})
  const task = vi.fn(async () => { throw new Error('upload failed') })
  const operation = startDraftOperation(owner, 'large file', task)
  await operation.done
  expect(operation.status).toBe('failed')
  list([]); unbind()
  f.invoke.mockClear(); f.listeners.get('bridge:reconnected')!()
  await Promise.resolve(); await Promise.resolve()
  expect(draftOperations.peek()).not.toContain(operation)
  operation.retry(); await operation.done
  expect(task).toHaveBeenCalledTimes(1)
  expect(f.invoke).not.toHaveBeenCalled()
})
