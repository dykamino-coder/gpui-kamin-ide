import { expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ listeners: new Map<string, (...args: any[]) => void>(), invoke: vi.fn() }))
vi.mock('../lib/bridge-transport', () => ({ inv: f.invoke, sub: (name: string, fn: (...args: any[]) => void) => f.listeners.set(name, fn) }))
vi.mock('../lib/webview-api', () => ({ vscodeApi: { getState: () => null, setState: vi.fn() } }))
import { connectDrafts } from './drafts'
import { bindOwnedDraft, draftOwner } from '../lib/draft-owner'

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
