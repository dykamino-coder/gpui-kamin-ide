import { beforeEach, describe, expect, it } from 'vitest'
import { jsonlEntriesByTab } from './jsonl'
import { forgetModCapability, mergeSubmissionRows, modCapabilities, noteSubmissionRows, pendingSubmissionRows, receiveSubmission, shouldToastDelivery, submissions } from './submissions'
import type { JsonlEntryData } from '../types/jsonl'
import { clearLocalQueue, enqueueLocal, localQueue, reconcileQueueWithEntries, sweepStaleQueue } from './queue'
import { storage } from '../lib/storage'
import { KNOWN_ENGINES, type TabInfo } from '../../shared/types'
import { tabs } from './tabs'

beforeEach(() => { clearLocalQueue('tab'); submissions.value = new Map(); jsonlEntriesByTab.value = new Map(); modCapabilities.value = new Map() })
describe('submission transcript identity', () => {
  it.each(KNOWN_ENGINES)('keeps the $name identity on local help after switching engines', info => {
    const previous = tabs.value
    try {
      tabs.value = [{ id: 'tab', engine: info.id } as TabInfo]
      receiveSubmission('tab', { id: 'help', text: '/help', state: 'queued' })
      tabs.value = [{ id: 'tab', engine: KNOWN_ENGINES.find(other => other.id !== info.id)!.id } as TabInfo]
      receiveSubmission('tab', { id: 'help', state: 'read', localResponse: 'Help' })
      expect(pendingSubmissionRows([], submissions.value.get('tab')!)[1].engine).toBe(info.id)
    } finally { tabs.value = previous }
  })
  it('removes a client-only Unconfirmed row after a definitive missing-receipt reply', () => {
    receiveSubmission('tab', { id: 'old-pty', text: 'remembered by one client', state: 'native' })
    receiveSubmission('tab', { id: '', known: [] })
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toHaveLength(1)
    const absent = { id: 'old-pty', state: 'cancelled' as const, committed: true, receiptMissing: true }
    receiveSubmission('tab', absent)
    receiveSubmission('tab', { id: '', known: [] })
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toEqual([])
    submissions.value = new Map()
    for (const tab of ['tab', 'second-client']) {
      receiveSubmission(tab, absent)
      receiveSubmission(tab, { id: '', known: [absent.id] })
      expect(pendingSubmissionRows([], submissions.value.get(tab)!)).toEqual([])
    }
  })
  it('does not recreate a server-dismissed row on repeated receipts, panel reload or another client', () => {
    const receipt = { id: 'dismissed', text: 'old message', state: 'cancelled' as const, committed: true }
    receiveSubmission('tab', { ...receipt, state: 'uncertain', committed: false })
    receiveSubmission('tab', receipt)
    receiveSubmission('tab', receipt)
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toEqual([])
    submissions.value = new Map() // reloaded panel
    for (const tab of ['tab', 'second-client']) {
      receiveSubmission(tab, receipt)
      receiveSubmission(tab, { id: '', known: [receipt.id] })
      expect(pendingSubmissionRows([], submissions.value.get(tab)!)).toEqual([])
    }
  })
  it('renders a local CLI response once in order before the following stored question', () => {
    const receipt = { id: 'help', text: '/manual', state: 'read' as const, committed: true, createdAt: 1000, localResponse: 'actual CLI output <literal>' }
    receiveSubmission('tab', receipt)
    receiveSubmission('tab', receipt)
    const rows = pendingSubmissionRows([], submissions.value.get('tab')!)
    expect(rows).toHaveLength(2)
    expect(rows[1].message?.content).toBe(receipt.localResponse)
    const native = [{ uuid: 'previous', timestamp: new Date(0).toISOString() }, { uuid: 'question', timestamp: new Date(2000).toISOString() }] as JsonlEntryData[]
    expect(mergeSubmissionRows(native, rows).map(row => row.uuid)).toEqual(['previous', 'help', 'help:local', 'question'])
  })
  it('does not restore a cancelled prompt on a later transport refusal', () => {
    storage.removeItem('input-draft:tab')
    receiveSubmission('tab', { id: 'cancelled', text: 'cancelled text', state: 'cancelled' })
    receiveSubmission('tab', { id: 'cancelled', text: 'cancelled text', state: 'cancelled', rejected: true })
    expect(storage.getItem('input-draft:tab')).toBeNull()
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toEqual([])
  })
  it('settles a local refusal, removes only its queued ID, and restores the full text once', () => {
    storage.removeItem('input-draft:tab')
    for (const id of ['one', 'two']) {
      receiveSubmission('tab', { id, text: 'same text', state: 'queued' })
      enqueueLocal('tab', 'same text', { id })
    }
    const refusal = { id: 'one', text: 'one\ntwo\nthree\nfour', state: 'cancelled' as const, rejected: true }
    receiveSubmission('tab', refusal)
    receiveSubmission('tab', refusal)
    expect(storage.getItem('input-draft:tab')).toBe(refusal.text)
    expect(localQueue.value.get('tab')?.map(item => item.id)).toEqual(['two'])
    expect(pendingSubmissionRows([], submissions.value.get('tab')!).map(row => row.submissionId)).toEqual(['two'])
    receiveSubmission('tab', { id: '', known: [] })
    expect(submissions.value.get('tab')![0].state).toBe('cancelled')
  })
  it('adds no row for a codex read receipt after the chat moved from Claude to ChatGPT', () => {
    receiveSubmission('tab', { id: '', capable: true })
    receiveSubmission('tab', { id: 'claude', text: 'on claude', state: 'queued' })
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toHaveLength(1)
    forgetModCapability('tab') // engine switch
    receiveSubmission('tab', { id: 'gpt', text: 'on gpt', state: 'queued' })
    receiveSubmission('tab', { id: 'gpt', state: 'read' })
    expect(pendingSubmissionRows([], submissions.value.get('tab')!).map(row => row.submissionId)).toEqual(['claude'])
  })
  it('toasts a delivery warning only for a message this view sent, once', () => {
    const warning = 'Bridge mod unavailable; using native terminal delivery.'
    const shownFor = (id: string) => submissions.peek().get('tab')?.find(item => item.id === id)
    const fallback = { id: 'mine', text: 'hello', state: 'fallback' as const, warning }
    receiveSubmission('tab', { id: 'mine', text: 'hello', state: 'queued', cancelable: true })
    expect(shouldToastDelivery(fallback, shownFor('mine'))).toBe(true)
    receiveSubmission('tab', fallback)
    expect(shouldToastDelivery(fallback, shownFor('mine'))).toBe(false) // duplicate frame
    // Replayed after a page reload: the view never held this receipt.
    expect(shouldToastDelivery({ ...fallback, id: 'replayed' }, shownFor('replayed'))).toBe(false)
    expect(shouldToastDelivery({ id: '', capable: false, warning }, undefined)).toBe(true)
  })
  it('clears a composer warning when a later receipt no longer carries it', () => {
    receiveSubmission('tab', { id: 'id', text: 'sent', state: 'queued', warning: 'Draft exists' })
    receiveSubmission('tab', { id: 'id', state: 'native' })
    expect(submissions.value.get('tab')![0].warning).toBeUndefined()
  })
  it('keeps identical queued prose separate and collapses only the acknowledged UUID', () => {
    for (const id of ['one', 'two', 'three']) receiveSubmission('tab', { id, text: 'same', state: 'queued' })
    const row = { type: 'attachment', uuid: 'stored-two' } as JsonlEntryData
    receiveSubmission('tab', { id: 'two', state: 'read', uuid: row.uuid })
    const items = submissions.value.get('tab')!
    expect(pendingSubmissionRows([row], items).map(row => row.submissionId)).toEqual(['one', 'three'])
    expect(pendingSubmissionRows([{ ...row, uuid: 'unrelated' }], items)).toHaveLength(3)
  })
  it('does not resurrect an acknowledged row when the transcript window is trimmed', () => {
    receiveSubmission('tab', { id: 'id', text: 'sent', state: 'read', uuid: 'stored' })
    noteSubmissionRows('tab', [{ uuid: 'stored' } as JsonlEntryData])
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toEqual([])
  })
  it('handles JSONL arriving before the receipt and removes cancelled rows', () => {
    jsonlEntriesByTab.value = new Map([['tab', [{ uuid: 'stored' } as JsonlEntryData]]])
    receiveSubmission('tab', { id: 'id', text: 'sent', state: 'read', uuid: 'stored' })
    receiveSubmission('tab', { id: 'cancel', text: 'never sent', state: 'cancelled' })
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toEqual([])
  })

  it('honors host commitment on a new page without the matching transcript row', () => {
    receiveSubmission('tab', { id: 'id', text: 'sent', state: 'read', uuid: 'stored', committed: true })
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toEqual([])
    receiveSubmission('tab', { id: 'id', state: 'native', committed: false })
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toEqual([])
    receiveSubmission('tab', { id: 'another', text: 'sent', state: 'read', uuid: 'different' })
    expect(pendingSubmissionRows([], submissions.value.get('tab')!).map(row => row.submissionId)).toEqual(['another'])
  })

  it('ends the queue item of a command the engine declined, and toasts its reason once', () => {
    const shownFor = (id: string) => submissions.peek().get('tab')?.find(item => item.id === id)
    receiveSubmission('tab', { id: 'compact', text: '/compact', state: 'queued', cancelable: true })
    receiveSubmission('tab', { id: 'compact', text: '/compact', state: 'fallback', cancelable: false })
    expect(localQueue.value.get('tab')?.map(item => item.id)).toEqual(['compact'])
    const declined = { id: 'compact', text: '/compact', state: 'cancelled' as const, warning: 'Antigravity: nothing to compact yet.' }
    expect(shouldToastDelivery(declined, shownFor('compact'))).toBe(true)
    receiveSubmission('tab', declined)
    expect(localQueue.value.has('tab')).toBe(false)
    expect(shouldToastDelivery(declined, shownFor('compact'))).toBe(false)
    // A waiting reason on a queued message stays on its badge.
    expect(shouldToastDelivery({ id: 'next', state: 'queued', warning: 'Waiting for Antigravity' }, shownFor('compact'))).toBe(false)
  })

  it('replays a fallback identity once and never resurrects it after JSONL acceptance', () => {
    const receipt = { id: 'fallback', text: 'queued message', state: 'fallback' as const }
    receiveSubmission('tab', receipt)
    receiveSubmission('tab', receipt)
    expect(localQueue.value.get('tab')?.map(item => item.id)).toEqual(['fallback'])
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toEqual([])
    jsonlEntriesByTab.value = new Map([['tab', [{ type: 'user', uuid: 'accepted', _ord: 1,
      message: { role: 'user', content: 'queued message' } }]]])
    reconcileQueueWithEntries('tab')
    expect(localQueue.value.has('tab')).toBe(false)
    receiveSubmission('tab', receipt)
    expect(localQueue.value.has('tab')).toBe(false)
  })

  it('drops a /resume queue item on its server completion receipt, though the view moved to another transcript', () => {
    jsonlEntriesByTab.value = new Map([['tab', [{ type: 'user', uuid: 'old', _ord: 40, message: { role: 'user', content: 'before clear' } }]]])
    const id = 'resume-1'
    const text = '/resume 0b6e1f1c-5a8a-4c4e-9d43-3f6a3c1f2b10'
    receiveSubmission('tab', { id, text, state: 'fallback', cancelable: false, createdAt: 1 })
    expect(localQueue.value.get('tab')?.map(item => item.id)).toEqual([id])
    // The resumed transcript: older rows, below the old watermark, no /resume row.
    jsonlEntriesByTab.value = new Map([['tab', [{ type: 'user', uuid: 'resumed', _ord: 3, message: { role: 'user', content: 'hello one' } }]]])
    reconcileQueueWithEntries('tab')
    expect(localQueue.value.get('tab')?.map(item => item.id)).toEqual([id])
    receiveSubmission('tab', { id, text, state: 'fallback', cancelable: false, committed: true, createdAt: 1 })
    expect(localQueue.value.has('tab')).toBe(false)
    // Replayed after a reattach: the settled command never comes back.
    receiveSubmission('tab', { id, text, state: 'fallback', cancelable: false, committed: true, createdAt: 1 })
    expect(localQueue.value.has('tab')).toBe(false)
  })

  it('never enqueues a terminal command first seen already completed', () => {
    receiveSubmission('tab', { id: 'replayed', text: '/clear', state: 'fallback', committed: true })
    expect(localQueue.value.has('tab')).toBe(false)
  })

  it('restores the host cursor and leaves acceptance to the host', () => {
    jsonlEntriesByTab.value = new Map([['tab', [{ type: 'user', uuid: 'accepted', _ord: 11,
      message: { role: 'user', content: 'queued message' } }]]])
    receiveSubmission('tab', { id: 'fallback', text: 'queued message', state: 'fallback',
      fallbackQueue: { afterOrd: 10, enqueuedAt: 123 } })
    expect(localQueue.value.get('tab')?.[0]).toMatchObject({ id: 'fallback', afterOrd: 10, enqueuedAt: 123, hostOwned: true })
    receiveSubmission('tab', { id: 'fallback', state: 'fallback', fallbackQueue: { afterOrd: 10, enqueuedAt: 123, consumed: true } })
    expect(localQueue.value.has('tab')).toBe(false)
  })

  it('does not reuse a consumed host row for the next identical pending message', () => {
    jsonlEntriesByTab.value = new Map([['tab', [{ type: 'user', uuid: 'accepted', _ord: 11,
      message: { role: 'user', content: 'same queued message' } }]]])
    receiveSubmission('tab', { id: 'first', text: 'same queued message', state: 'fallback',
      fallbackQueue: { afterOrd: 10, enqueuedAt: 123, consumed: true } })
    receiveSubmission('tab', { id: 'second', text: 'same queued message', state: 'fallback',
      fallbackQueue: { afterOrd: 10, enqueuedAt: 124 } })
    reconcileQueueWithEntries('tab')
    sweepStaleQueue()
    expect(localQueue.value.get('tab')?.map(item => item.id)).toEqual(['second'])
  })

  it('honors host consumption even when the accepted row is outside the replay window', () => {
    const receipt = { id: 'fallback', text: 'queued message', state: 'fallback' as const,
      fallbackQueue: { afterOrd: 10, enqueuedAt: 123 } }
    receiveSubmission('tab', receipt)
    expect(localQueue.value.get('tab')?.[0].enqueuedAt).toBe(123)
    receiveSubmission('tab', { ...receipt, fallbackQueue: { ...receipt.fallbackQueue, consumed: true } })
    expect(localQueue.value.has('tab')).toBe(false)
    // New page with no prior receipt or transcript state.
    submissions.value = new Map()
    receiveSubmission('tab', { ...receipt, fallbackQueue: { ...receipt.fallbackQueue, consumed: true } })
    expect(localQueue.value.has('tab')).toBe(false)
  })

  it('retains host display dismissal across late receipts and a fresh page without cancelling delivery', () => {
    const receipt = { id: 'fallback', text: 'restore in composer', state: 'fallback' as const,
      fallbackQueue: { afterOrd: 10, enqueuedAt: 123 } }
    receiveSubmission('tab', receipt)
    expect(localQueue.value.has('tab')).toBe(true)
    receiveSubmission('tab', { ...receipt, fallbackQueue: { ...receipt.fallbackQueue, dismissed: true } })
    expect(localQueue.value.has('tab')).toBe(false)
    receiveSubmission('tab', receipt)
    expect(submissions.value.get('tab')![0].fallbackQueue?.dismissed).toBe(true)
    expect(submissions.value.get('tab')![0].state).toBe('fallback')
    submissions.value = new Map()
    receiveSubmission('tab', { ...receipt, fallbackQueue: { ...receipt.fallbackQueue, dismissed: true } })
    receiveSubmission('tab', receipt)
    expect(localQueue.value.has('tab')).toBe(false)
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toEqual([])
  })
})

describe('stale pending receipts settle from the transcript', () => {
  const user = (uuid: string, text: string, extra: Partial<JsonlEntryData> = {}): JsonlEntryData =>
    ({ type: 'user', uuid, message: { role: 'user', content: text }, ...extra }) as JsonlEntryData
  const pending = () => pendingSubmissionRows(jsonlEntriesByTab.value.get('tab') ?? [], submissions.value.get('tab') ?? [])
    .map(row => row.submissionId)
  const append = (...rows: JsonlEntryData[]) => {
    jsonlEntriesByTab.value = new Map([['tab', [...(jsonlEntriesByTab.value.get('tab') ?? []), ...rows]]])
    noteSubmissionRows('tab', rows)
  }
  const t0 = Date.parse('2026-11-10T10:00:00Z')

  it('drops an unconfirmed bubble once the CLI wrote the same prompt after it', () => {
    receiveSubmission('tab', { id: 'u', text: 'do not touch the role', state: 'uncertain', createdAt: t0 })
    expect(pending()).toEqual(['u'])
    append(user('row', 'do not touch the role', { timestamp: new Date(t0 + 500).toISOString() }))
    expect(pending()).toEqual([])
  })

  it('turns a queued receipt the restarted server forgot into a dismissible one, then settles it', () => {
    receiveSubmission('tab', { id: 'lost', text: 'queued before restart', state: 'queued', cancelable: true, createdAt: t0 })
    receiveSubmission('tab', { id: 'kept', text: 'still tracked', state: 'queued', cancelable: true, createdAt: t0 })
    receiveSubmission('tab', { id: '', known: ['kept'] })
    const [lost, kept] = submissions.value.get('tab')!
    expect(lost).toMatchObject({ state: 'uncertain', cancelable: false })
    expect(lost.warning).toMatch(/no longer tracks/)
    expect(kept).toMatchObject({ state: 'queued', cancelable: true })
    append(user('row', 'queued before restart', { timestamp: new Date(t0 + 60_000).toISOString() }))
    expect(pending()).toEqual(['kept'])
  })

  it('never lets an older identical prompt confirm a new receipt', () => {
    jsonlEntriesByTab.value = new Map([['tab', [user('old', 'again', { timestamp: new Date(t0 - 60_000).toISOString() })]]])
    receiveSubmission('tab', { id: 'new', text: 'again', state: 'uncertain', createdAt: t0 })
    noteSubmissionRows('tab', [])
    expect(pending()).toEqual(['new'])
  })

  it('without server time trusts only positioned rows past its watermark', () => {
    jsonlEntriesByTab.value = new Map([['tab', [user('old', 'again', { _ord: 5 })]]])
    receiveSubmission('tab', { id: 'new', text: 'again', state: 'uncertain' })
    append(user('live', 'again'))
    expect(pending()).toEqual(['new'])
    append(user('replayed', 'again', { _ord: 6 }))
    expect(pending()).toEqual([])
  })

  it('confirms identical prompts one row each', () => {
    for (const id of ['a', 'b']) receiveSubmission('tab', { id, text: 'same', state: 'uncertain', createdAt: t0 })
    append(user('r1', 'same', { timestamp: new Date(t0 + 1).toISOString() }))
    expect(pending()).toEqual(['b'])
    append(user('r2', 'same', { timestamp: new Date(t0 + 2).toISOString() }))
    expect(pending()).toEqual([])
  })
})

it('shows an addressed action rejection without reviving a completed submission', () => {
  receiveSubmission('tab', { id: 'done', state: 'read', committed: true, localResponse: 'captured answer' })
  const rejection = { id: 'done', actionRejected: true, warning: 'The dialog changed.' }
  expect(shouldToastDelivery(rejection, submissions.value.get('tab')![0])).toBe(true)
  receiveSubmission('tab', rejection)
  receiveSubmission('tab', { ...rejection, id: 'unknown' })
  expect(submissions.value.get('tab')).toEqual([expect.objectContaining({ id: 'done', state: 'read', committed: true, localResponse: 'captured answer', warning: rejection.warning })])
})
