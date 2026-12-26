// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { signal } from '@preact/signals'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

const state = vi.hoisted(() => ({ send: vi.fn(() => 'claim-request') }))
vi.mock('./send-message', () => ({ sendMessageToTab: state.send }))
const receipts = signal(new Map<string, any[]>())
vi.mock('../signals/submissions', () => ({ get submissions() { return receipts } }))
const { claimNavigationDraft } = await import('./navigation-grant')
const bridge = {} as KaminBridgeApi
const grant = { requestId: 'offer', draft: { text: 'original', attachments: [] } }

beforeEach(() => { receipts.value = new Map(); sessionStorage.clear(); state.send.mockClear() })

it('only accepts the receipt of its explicit claim, not an offer or another window grant', async () => {
  const pending = claimNavigationDraft(bridge, 'tab', 'offer')
  let settled = false
  void pending.then(() => { settled = true })
  receipts.value = new Map([['tab', [{ id: 'snapshot-offer', navigation: { restoreGrant: grant } }]]])
  receipts.value = new Map([['observer', [{ id: 'claim-request', navigation: { restoreGrant: grant } }]]])
  await Promise.resolve()
  expect(settled).toBe(false)
  receipts.value = new Map([['tab', [{ id: 'claim-request', navigation: { restoreGrant: grant } }]]])
  expect(await pending).toEqual(grant)
  expect(state.send).toHaveBeenCalledWith(bridge, 'tab', expect.stringMatching(/^\/rewind claim offer \S+$/))
})

it.each([true, false])('an expired/refused offer cannot authorize a draft write, rejected=%s', async rejected => {
  const pending = claimNavigationDraft(bridge, 'tab', 'offer')
  receipts.value = new Map([['tab', [{ id: 'claim-request', ...(rejected ? { rejected: true } : { navigation: { detail: 'expired' } }) }]]])
  expect(await pending).toBeUndefined()
})

it('keeps the same window identity across a retry after reload', async () => {
  for (let i = 0; i < 2; i++) {
    receipts.value = new Map()
    const pending = claimNavigationDraft(bridge, 'tab', 'offer')
    receipts.value = new Map([['tab', [{ id: 'claim-request', navigation: { restoreGrant: grant } }]]])
    await pending
  }
  expect(state.send.mock.calls[1]).toEqual(state.send.mock.calls[0])
})
