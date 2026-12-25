// @vitest-environment jsdom
// Why a message was refused stands beside the input of its chat. The toast
// said the same once more over it; it is for a chat the person is not looking at.
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { SubmissionUpdate, TabInfo } from '@kamin/bridge-contracts/types'
import { setDraftNotice } from '../../signals/draft-notices'
import { keptRefusals } from '../../signals/kept-refusals'
import { forgetSubmissions, optimisticSubmission } from '../../signals/submissions'
import { activeTabId, tabs } from '../../signals/tabs'
import { toasts } from '../../signals/toasts'
import { listenToSubmissions } from './submissions'
import type { ListenerPage } from './page'

let hear: (tabId: string, data: SubmissionUpdate) => void
let stop: () => void
beforeEach(() => {
  tabs.value = ['open', 'other'].map(id => ({ id, engine: 'codex', status: 'connected' }) as TabInfo)
  activeTabId.value = 'open'
  const bridge = { listTabs: async () => [], onTabListChanged: () => () => {},
    onSubmission: (listener: typeof hear) => { hear = listener; return () => {} } }
  stop = listenToSubmissions({ bridge, role: 'tools' } as unknown as ListenerPage)
})
afterEach(() => {
  stop()
  for (const id of ['open', 'other']) { forgetSubmissions(id); setDraftNotice(id, undefined) }
  keptRefusals.value = new Map()
  toasts.value = []
})
const REASON = 'Blocked by a hook'
const refuse = (tabId: string, id: string) =>
  hear(tabId, { id, text: 'message', state: 'cancelled', rejected: true, warning: REASON })
const said = () => toasts.value.map(toast => toast.message)

it('a refusal in the open chat is said beside the input, not in a toast', () => {
  const id = optimisticSubmission('open', 'message')
  setDraftNotice('open', `${REASON} The attached file could not be kept.`)
  refuse('open', id)
  expect(said()).toEqual([])
})

it('a refusal in another chat is told by a toast', () => {
  const id = optimisticSubmission('other', 'message')
  setDraftNotice('other', REASON)
  refuse('other', id)
  expect(said()).toEqual([REASON])
})

it('a refusal the open chat does not explain itself still gets a toast', () => {
  const id = optimisticSubmission('open', 'message')
  setDraftNotice('open', 'an earlier reason')
  refuse('open', id)
  expect(said()).toEqual([REASON])
})

it('the card of a kept message says the reason, so the open chat needs no toast', () => {
  const id = optimisticSubmission('open', 'message')
  hear('open', { id, state: 'cancelled', rejected: true, kept: { bytes: 7 },
    warning: `${REASON}. The refused message (7 bytes) was not put back into the input.` })
  refuse('open', id)
  expect(said()).toEqual([])
})
