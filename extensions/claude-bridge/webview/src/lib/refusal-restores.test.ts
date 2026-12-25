// A refused message comes back to the composer with its attachments whichever
// view receives the refusal: also a view reloaded while the message was in
// flight, which no longer holds the draft it was sent from.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as draftPort from './input-draft-port'
import { storage } from './storage'
import { rememberOriginal, sendMessageToTab } from './send-message'
import { installRefusalRestores } from './refusal-restores'
import { forgetSubmissions, receiveSubmission } from '../signals/submissions'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

const file = { path: 'C:/work/screen.png', name: 'screen.png', ext: 'png' }
let serial = 0
let tab = ''
let held: Map<string, Array<{ id: string; draft: WorkspaceDraft }>>
let bridge: KaminBridgeApi & { claimRefusalRestores: ReturnType<typeof vi.fn> }
let uninstall: () => void = () => {}

beforeEach(() => {
  tab = `restores-${++serial}`
  held = new Map()
  // The host keeps each refused draft until it is claimed, then hands it out once.
  const claimRefusalRestores = vi.fn(async (tabId: string, ids?: string[]) => {
    const all = held.get(tabId) ?? []
    const taken = all.filter((item) => !ids || ids.includes(item.id))
    held.set(tabId, all.filter((item) => !taken.includes(item)))
    return taken
  })
  bridge = { submitText: vi.fn(), submissionAction: vi.fn(), claimRefusalRestores } as never
})
afterEach(() => {
  uninstall()
  forgetSubmissions(tab)
  vi.restoreAllMocks()
})
const refusal = (id: string, extra: object = {}) => ({
  id, text: 'wire text', state: 'cancelled' as const, rejected: true, warning: 'Message not sent.', ...extra,
})
const composer = () => ({
  text: storage.getItem('input-draft:' + tab),
  attachments: JSON.parse(storage.getItem('input-attachments:' + tab) ?? '[]'),
})
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

it('a view reloaded while the message was in flight gets it back with its attachments, once', async () => {
  uninstall = installRefusalRestores(bridge).dispose
  // Sent before the reload: this view never saw the send.
  held.set(tab, [{ id: 'lost', draft: { text: 'look at this', attachments: [file] } }])
  receiveSubmission(tab, refusal('lost'))
  receiveSubmission(tab, refusal('lost'))
  receiveSubmission(tab, refusal('lost', { snapshot: true }))
  await settle()
  expect(composer()).toEqual({ text: 'look at this', attachments: [file] })
  expect(bridge.claimRefusalRestores).toHaveBeenCalledTimes(1)
  expect(bridge.claimRefusalRestores).toHaveBeenCalledWith(tab, ['lost'])
})

it('a refusal that arrived while the view was reloading is claimed when it starts', async () => {
  held.set(tab, [{ id: 'early', draft: { text: 'sent before reload', attachments: [file] } }])
  const restores = installRefusalRestores(bridge)
  uninstall = restores.dispose
  restores.claimPending([tab])
  await settle()
  expect(composer()).toEqual({ text: 'sent before reload', attachments: [file] })
  restores.claimPending([tab])
  await settle()
  expect(composer().text).toBe('sent before reload')
})

it('the view that sent it takes the host draft, so a later reload cannot bring it back twice', async () => {
  uninstall = installRefusalRestores(bridge).dispose
  const message = 'mine\n' + file.path
  rememberOriginal(tab, message, { text: 'mine', attachments: [file] })
  const id = sendMessageToTab(bridge, tab, message)
  held.set(tab, [{ id, draft: { text: 'mine', attachments: [file] } }])
  receiveSubmission(tab, refusal(id))
  await settle()
  expect(composer()).toEqual({ text: 'mine', attachments: [file] })
  expect(held.get(tab)).toEqual([])
})

it('without a host store the sending view still returns its own draft', async () => {
  bridge.claimRefusalRestores.mockRejectedValue(new Error('no handler'))
  uninstall = installRefusalRestores(bridge).dispose
  const message = 'own\n' + file.path
  rememberOriginal(tab, message, { text: 'own', attachments: [file] })
  const id = sendMessageToTab(bridge, tab, message)
  receiveSubmission(tab, refusal(id))
  await settle()
  expect(composer()).toEqual({ text: 'own', attachments: [file] })
})

it('in the browser the host puts it back into the stored draft; the page does not', async () => {
  const edit = vi.fn()
  vi.spyOn(draftPort, 'inputDraftPort').mockReturnValue({ watch: () => () => {}, save: () => {}, edit, ready: () => true })
  uninstall = installRefusalRestores(bridge).dispose
  held.set(tab, [{ id: 'x', draft: { text: 'x', attachments: [] } }])
  receiveSubmission(tab, refusal('x'))
  await settle()
  expect(edit).not.toHaveBeenCalled()
  expect(bridge.claimRefusalRestores).not.toHaveBeenCalled()
})
