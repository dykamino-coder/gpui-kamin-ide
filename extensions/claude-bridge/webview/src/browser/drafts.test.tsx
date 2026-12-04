import { expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ listeners: new Map<string, (...args: any[]) => void>(), invoke: vi.fn() }))
vi.mock('../lib/bridge-transport', () => ({ inv: f.invoke, sub: (name: string, fn: (...args: any[]) => void) => f.listeners.set(name, fn) }))
vi.mock('../lib/webview-api', () => ({ vscodeApi: { getState: () => null, setState: vi.fn() } }))
import { connectDrafts } from './drafts'
import { bindOwnedDraft, draftOwner, draftOperations, startDraftOperation } from '../lib/draft-owner'

it('A4 releases the closed owner and its host watch before reconnect', async () => {
  f.invoke.mockResolvedValue({ revision: 0, value: { text: '', attachments: [] } })
  connectDrafts()
  f.listeners.get('tab:list-changed')!([{ id: 'closed-chat' }])
  const owner = draftOwner('closed-chat')
  const unbind = bindOwnedDraft('closed-chat', () => {})
  await Promise.resolve(); await Promise.resolve()
  f.listeners.get('tab:list-changed')!([])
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
  f.listeners.get('tab:list-changed')!([{ id: 'failed-closed-chat' }])
  const owner = draftOwner('failed-closed-chat')
  const unbind = bindOwnedDraft(owner.tabId, () => {})
  const task = vi.fn(async () => { throw new Error('upload failed') })
  const operation = startDraftOperation(owner, 'large file', task)
  await operation.done
  expect(operation.status).toBe('failed')
  f.listeners.get('tab:list-changed')!([]); unbind()
  f.invoke.mockClear(); f.listeners.get('bridge:reconnected')!()
  await Promise.resolve(); await Promise.resolve()
  expect(draftOperations.peek()).not.toContain(operation)
  operation.retry(); await operation.done
  expect(task).toHaveBeenCalledTimes(1)
  expect(f.invoke).not.toHaveBeenCalled()
})
