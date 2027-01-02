import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as draftPort from '../lib/input-draft-port'
import { WorkspaceDraftClient } from '@kamin/bridge-client/composer'
import { jsonlEntriesByTab } from './jsonl'
import {
  forgetModCapability,
  mergeSubmissionRows,
  modCapabilities,
  noteSubmissionRows,
  optimisticSubmission,
  pendingSubmissionRows,
  receiveSubmission,
  shouldToastDelivery,
  submissions,
} from './submissions'

import type { JsonlEntryData } from '../types/jsonl'
import { clearLocalQueue, enqueueLocal, localQueue, reconcileQueueWithEntries } from './queue'
import { storage } from '../lib/storage'
import { KNOWN_ENGINES, type TabInfo } from '@kamin/bridge-contracts/types'
import { tabs } from './tabs'

beforeEach(() => {
  clearLocalQueue('tab')
  submissions.value = new Map()
  jsonlEntriesByTab.value = new Map()
  modCapabilities.value = new Map()
})
afterEach(() => vi.restoreAllMocks())
/** The chat's transcript is this one prompt. */
function transcript(uuid: string, _ord: number, content: string): void {
  jsonlEntriesByTab.value = new Map([['tab', [{ type: 'user', uuid, _ord, message: { role: 'user', content } }]]])
}

/** A `/compact` the CLI turned down, and how its sender's page holds it. */
function refusedCompact(id: string, snapshot: boolean) {
  const refusal = {
    id,
    text: '/compact',
    state: 'cancelled' as const,
    rejected: true,
    snapshot,
    warning: 'Nothing to compact',
  }
  const shown = () =>
    submissions
      .peek()
      .get('tab')
      ?.find((item) => item.id === id)
  return { refusal, shown }
}

describe('submission transcript identity', () => {
  it.each([true, false].flatMap((local) => [true, false].map((snapshot) => ({ local, snapshot }))))(
    'browser draft and notification share the live outcome decision: %j',
    async ({ local, snapshot }) => {
      const writes: string[] = []
      let rendered = ''
      const client = new WorkspaceDraftClient({
        get: async () => ({
          revision: 0,
          value: { text: '', attachments: [] },
        }),
        update: async (_id, revision, value) => {
          writes.push(value.text)
          return { accepted: true, state: { revision: revision + 1, value } }
        },
      })
      client.watch('tab', (value) => {
        rendered = value.text
      })
      await client.edit('tab', (value) => value)
      let editing: Promise<void> | undefined
      vi.spyOn(draftPort, 'inputDraftPort').mockReturnValue({
        watch: (id, apply) => client.watch(id, apply),
        save: (id, value) => client.save(id, value),
        edit: (id, change) => {
          editing = client.edit(id, change)
        },
        ready: () => true,
      })
      const id = local ? optimisticSubmission('tab', '/compact') : 'observer'
      const { refusal, shown } = refusedCompact(id, snapshot)
      expect(shouldToastDelivery(refusal, shown())).toBe(local && !snapshot)
      receiveSubmission('tab', refusal)
      await editing
      expect(rendered).toBe(local && !snapshot ? '/compact' : '')
      expect(writes).toEqual(local && !snapshot ? ['/compact'] : [])
      expect(shouldToastDelivery({ ...refusal, snapshot: false }, shown())).toBe(false)
      receiveSubmission('tab', { ...refusal, snapshot: false })
      await editing
      expect(writes).toEqual(local && !snapshot ? ['/compact'] : [])
    },
  )
  it.each(KNOWN_ENGINES)('keeps the $name identity on local help after switching engines', (info) => {
    const previous = tabs.value
    try {
      tabs.value = [{ id: 'tab', engine: info.id } as TabInfo]
      receiveSubmission('tab', {
        id: 'help',
        text: '/help',
        state: 'queued',
      })
      tabs.value = [
        {
          id: 'tab',
          engine: KNOWN_ENGINES.find((other) => other.id !== info.id)!.id,
        } as TabInfo,
      ]
      receiveSubmission('tab', {
        id: 'help',
        state: 'read',
        localResponse: 'Help',
      })
      expect(pendingSubmissionRows([], submissions.value.get('tab')!)[1].engine).toBe(info.id)
    } finally {
      tabs.value = previous
    }
  })
  it('removes a client-only Unconfirmed row after a definitive missing-receipt reply', () => {
    receiveSubmission('tab', {
      id: 'old-pty',
      text: 'remembered by one client',
      state: 'native',
    })
    receiveSubmission('tab', { id: '', known: [] })
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toHaveLength(1)
    const absent = {
      id: 'old-pty',
      state: 'cancelled' as const,
      committed: true,
      receiptMissing: true,
    }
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
    const receipt = {
      id: 'dismissed',
      text: 'old message',
      state: 'cancelled' as const,
      committed: true,
    }
    receiveSubmission('tab', {
      ...receipt,
      state: 'uncertain',
      committed: false,
    })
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
    const receipt = {
      id: 'help',
      text: '/manual',
      state: 'read' as const,
      committed: true,
      createdAt: 1000,
      localResponse: 'actual CLI output <literal>',
    }
    receiveSubmission('tab', receipt)
    receiveSubmission('tab', receipt)
    const rows = pendingSubmissionRows([], submissions.value.get('tab')!)
    expect(rows).toHaveLength(2)
    expect(rows[1].message?.content).toBe(receipt.localResponse)
    const native = [
      { uuid: 'previous', timestamp: new Date(0).toISOString() },
      { uuid: 'question', timestamp: new Date(2000).toISOString() },
    ] as JsonlEntryData[]
    expect(mergeSubmissionRows(native, rows).map((row) => row.uuid)).toEqual([
      'previous',
      'help',
      'help:local',
      'question',
    ])
  })

  it('keeps a side question in its place while its answer grows, and after it', () => {
    const asked = { id: 'side', text: '/btw what is this', createdAt: 1000, localResponseTitle: 'Side question' }
    const rows = () => pendingSubmissionRows([], submissions.value.get('tab')!).map((row) => row.message?.content)
    receiveSubmission('tab', { ...asked, state: 'sending' })
    expect(rows()).toEqual(['/btw what is this'])
    receiveSubmission('tab', { ...asked, state: 'sending', localResponse: '' })
    expect(rows()).toEqual(['/btw what is this'])
    receiveSubmission('tab', { ...asked, state: 'sending', localResponse: 'A te' })
    expect(rows()).toEqual(['/btw what is this', 'A te'])
    receiveSubmission('tab', { ...asked, state: 'read', committed: true, localResponse: 'A test' })
    expect(rows()).toEqual(['/btw what is this', 'A test'])
  })
  it('shows an unconfirmed message where it was sent, not below newer stored rows', () => {
    receiveSubmission('tab', {
      id: 'old',
      text: 'sent four hours ago',
      state: 'uncertain',
      createdAt: 1000,
    })
    receiveSubmission('tab', {
      id: 'waiting',
      text: 'still queued',
      state: 'queued',
      createdAt: 1500,
    })
    const rows = pendingSubmissionRows([], submissions.value.get('tab')!)
    const stored = [
      { uuid: 'before', timestamp: new Date(0).toISOString() },
      { uuid: 'newer', timestamp: new Date(2000).toISOString() },
    ] as JsonlEntryData[]
    // A message still waiting stays last: it has not reached the CLI yet.
    expect(mergeSubmissionRows(stored, rows).map((row) => row.uuid)).toEqual(['before', 'old', 'newer', 'waiting'])
  })

  it('does not restore a cancelled prompt on a later transport refusal', () => {
    storage.removeItem('input-draft:tab')
    receiveSubmission('tab', {
      id: 'cancelled',
      text: 'cancelled text',
      state: 'cancelled',
    })
    receiveSubmission('tab', {
      id: 'cancelled',
      text: 'cancelled text',
      state: 'cancelled',
      rejected: true,
    })
    expect(storage.getItem('input-draft:tab')).toBeNull()
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toEqual([])
  })
  it('settles a local refusal, removes only its queued ID, and restores the full text once', () => {
    storage.removeItem('input-draft:tab')
    const ids = [optimisticSubmission('tab', 'same text'), optimisticSubmission('tab', 'same text')]
    for (const id of ids) {
      enqueueLocal('tab', 'same text', { id })
    }
    const refusal = {
      id: ids[0],
      text: 'one\ntwo\nthree\nfour',
      state: 'cancelled' as const,
      rejected: true,
    }
    receiveSubmission('tab', refusal)
    receiveSubmission('tab', refusal)
    expect(storage.getItem('input-draft:tab')).toBe(refusal.text)
    expect(localQueue.value.get('tab')?.map((item) => item.id)).toEqual([ids[1]])
    expect(pendingSubmissionRows([], submissions.value.get('tab')!).map((row) => row.submissionId)).toEqual([ids[1]])
    receiveSubmission('tab', { id: '', known: [] })
    expect(submissions.value.get('tab')![0].state).toBe('cancelled')
  })
  it.each([true, false].flatMap((local) => [true, false].map((snapshot) => ({ local, snapshot }))))(
    'restores and notifies the first refusal only for its sender: %j',
    ({ local, snapshot }) => {
      storage.removeItem('input-draft:tab')
      const id = local ? optimisticSubmission('tab', '/compact') : 'other-client'
      const { refusal, shown } = refusedCompact(id, snapshot)
      expect(shouldToastDelivery(refusal, shown())).toBe(local && !snapshot)
      receiveSubmission('tab', refusal)
      expect(storage.getItem('input-draft:tab')).toBe(local && !snapshot ? '/compact' : null)
      storage.removeItem('input-draft:tab')
      expect(shouldToastDelivery(refusal, shown())).toBe(false)
      receiveSubmission('tab', {
        id,
        text: '/compact',
        state: 'cancelled',
        rejected: true,
      })
      expect(storage.getItem('input-draft:tab')).toBeNull()
    },
  )
  it.each([32, 256, 257])(
    'does not restore an old rejected command after %i newer receipts or a second view',
    (count) => {
      storage.removeItem('input-draft:tab')
      const id = optimisticSubmission('tab', '/compact')
      const refusal = {
        id,
        text: '/compact',
        state: 'cancelled' as const,
        rejected: true,
      }
      receiveSubmission('tab', refusal)
      expect(storage.getItem('input-draft:tab')).toBe('/compact')
      storage.removeItem('input-draft:tab')
      for (let i = 0; i < count; i++) receiveSubmission('tab', { id: `later-${i}`, state: 'cancelled' })
      receiveSubmission('tab', { ...refusal, snapshot: true })
      expect(storage.getItem('input-draft:tab')).toBeNull()
      submissions.value = new Map() // another IDE has no local optimistic send
      receiveSubmission('tab', refusal) // also safe with an older server
      expect(storage.getItem('input-draft:tab')).toBeNull()
    },
  )
  it('adds no row for a codex read receipt after the chat moved from Claude to ChatGPT', () => {
    receiveSubmission('tab', { id: '', capable: true })
    receiveSubmission('tab', {
      id: 'claude',
      text: 'on claude',
      state: 'queued',
    })
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toHaveLength(1)
    forgetModCapability('tab') // engine switch
    receiveSubmission('tab', { id: 'gpt', text: 'on gpt', state: 'queued' })
    receiveSubmission('tab', { id: 'gpt', state: 'read' })
    expect(pendingSubmissionRows([], submissions.value.get('tab')!).map((row) => row.submissionId)).toEqual(['claude'])
  })
  it('toasts a delivery warning only for a message this view sent, once', () => {
    const warning = 'Bridge mod unavailable; using native terminal delivery.'
    const shownFor = (id: string) =>
      submissions
        .peek()
        .get('tab')
        ?.find((item) => item.id === id)
    const id = optimisticSubmission('tab', 'hello')
    const fallback = { id, text: 'hello', state: 'fallback' as const, warning }
    expect(shouldToastDelivery(fallback, shownFor(id))).toBe(true)
    receiveSubmission('tab', fallback)
    expect(shouldToastDelivery(fallback, shownFor(id))).toBe(false) // duplicate frame
    // Replayed after a page reload: the view never held this receipt.
    expect(shouldToastDelivery({ ...fallback, id: 'replayed' }, shownFor('replayed'))).toBe(false)
    expect(shouldToastDelivery({ id: '', capable: false, warning }, undefined)).toBe(true)
  })
  it('clears a composer warning when a later receipt no longer carries it', () => {
    receiveSubmission('tab', {
      id: 'id',
      text: 'sent',
      state: 'queued',
      warning: 'Draft exists',
    })
    receiveSubmission('tab', { id: 'id', state: 'native' })
    expect(submissions.value.get('tab')![0].warning).toBeUndefined()
  })
  it('keeps identical queued prose separate and collapses only the acknowledged UUID', () => {
    for (const id of ['one', 'two', 'three']) receiveSubmission('tab', { id, text: 'same', state: 'queued' })
    const row = {
      type: 'user',
      uuid: 'stored-two',
      message: { content: 'same' },
    } as JsonlEntryData
    receiveSubmission('tab', { id: 'two', state: 'read', uuid: row.uuid })
    const items = submissions.value.get('tab')!
    expect(pendingSubmissionRows([row], items).map((row) => row.submissionId)).toEqual(['one', 'three'])
    expect(pendingSubmissionRows([{ ...row, uuid: 'unrelated' }], items)).toHaveLength(3)
  })
  it('does not resurrect an acknowledged row when the transcript window is trimmed', () => {
    receiveSubmission('tab', {
      id: 'id',
      text: 'sent',
      state: 'read',
      uuid: 'stored',
    })
    noteSubmissionRows('tab', [
      {
        type: 'user',
        uuid: 'stored',
        message: { content: 'sent' },
      } as JsonlEntryData,
    ])
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toEqual([])
  })
  it('matches early Codex rows one-to-one while waiting for the authoritative UUID', () => {
    const previous = tabs.value
    tabs.value = [{ id: 'tab', engine: 'codex' } as TabInfo]
    try {
      const row = (uuid: string, _ord: number): JsonlEntryData => ({
        type: 'user',
        message: { role: 'user', content: 'same' },
        uuid,
        _ord,
      })
      const entries = [row('old', 10)]
      jsonlEntriesByTab.value = new Map([['tab', entries]])
      const ids = [optimisticSubmission('tab', 'same'), optimisticSubmission('tab', 'same')]
      for (const id of ids) receiveSubmission('tab', { id, state: 'read' })
      const pending = () => pendingSubmissionRows(entries, submissions.value.get('tab')!).map((r) => r.submissionId)
      expect(pending()).toEqual(ids)
      entries.push(row('first', 11))
      noteSubmissionRows('tab', entries)
      expect(pending()).toEqual([ids[1]])
      receiveSubmission('tab', {
        id: ids[0]!,
        state: 'read',
        uuid: 'first',
        committed: true,
      })
      expect(pending()).toEqual([ids[1]])
      entries.push(row('second', 12))
      expect(pending()).toEqual([])
      receiveSubmission('tab', {
        id: ids[1]!,
        state: 'read',
        uuid: 'second',
        committed: true,
      })
      entries.length = 0
      expect(pending()).toEqual([])
    } finally {
      tabs.value = previous
    }
  })

  it('handles JSONL arriving before the receipt and removes cancelled rows', () => {
    jsonlEntriesByTab.value = new Map([['tab', [{ uuid: 'stored' } as JsonlEntryData]]])
    receiveSubmission('tab', {
      id: 'id',
      text: 'sent',
      state: 'read',
      uuid: 'stored',
    })
    receiveSubmission('tab', {
      id: 'cancel',
      text: 'never sent',
      state: 'cancelled',
    })
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toEqual([])
  })

  it('honors host commitment on a new page without the matching transcript row', () => {
    receiveSubmission('tab', {
      id: 'id',
      text: 'sent',
      state: 'read',
      uuid: 'stored',
      committed: true,
    })
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toEqual([])
    receiveSubmission('tab', { id: 'id', state: 'native', committed: false })
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toEqual([])
    receiveSubmission('tab', {
      id: 'another',
      text: 'sent',
      state: 'read',
      uuid: 'different',
    })
    expect(pendingSubmissionRows([], submissions.value.get('tab')!).map((row) => row.submissionId)).toEqual(['another'])
  })

  it('takes away the sent row of a command the engine declined, and toasts its reason once', () => {
    const shownFor = (id: string) =>
      submissions
        .peek()
        .get('tab')
        ?.find((item) => item.id === id)
    const id = optimisticSubmission('tab', '/compact')
    receiveSubmission('tab', {
      id,
      text: '/compact',
      state: 'fallback',
      cancelable: false,
    })
    const rows = () => pendingSubmissionRows([], submissions.peek().get('tab')!).map((row) => row.submissionId)
    expect(rows()).toEqual([id])
    const declined = {
      id,
      text: '/compact',
      state: 'cancelled' as const,
      warning: 'Antigravity: nothing to compact yet.',
    }
    expect(shouldToastDelivery(declined, shownFor(id))).toBe(true)
    receiveSubmission('tab', declined)
    expect(rows()).toEqual([])
    expect(localQueue.value.has('tab')).toBe(false)
    expect(shouldToastDelivery(declined, shownFor(id))).toBe(false)
    // A waiting reason on a queued message stays on its badge.
    expect(
      shouldToastDelivery({ id: 'next', state: 'queued', warning: 'Waiting for Antigravity' }, shownFor('compact')),
    ).toBe(false)
  })

  it('clears localQueue when a fallback slash command of another view settles as read, uncertain, or committed', () => {
    for (const outcome of [
      { state: 'read' as const },
      { state: 'uncertain' as const, warning: 'unconfirmed' },
      { state: 'fallback' as const, committed: true },
    ]) {
      const id = crypto.randomUUID()
      receiveSubmission('tab', {
        id,
        text: '/compact',
        state: 'fallback',
        cancelable: false,
        fallbackQueue: { afterOrd: 0, enqueuedAt: Date.now() },
      })
      expect(localQueue.value.get('tab')?.map((item) => item.id)).toEqual([id])
      receiveSubmission('tab', { id, text: '/compact', ...outcome })
      expect(localQueue.value.has('tab')).toBe(false)
    }
  })

  it('replays a fallback identity once and never resurrects it after JSONL acceptance', () => {
    const receipt = {
      id: 'fallback',
      text: 'queued message',
      state: 'fallback' as const,
    }
    receiveSubmission('tab', receipt)
    receiveSubmission('tab', receipt)
    expect(localQueue.value.get('tab')?.map((item) => item.id)).toEqual(['fallback'])
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toEqual([])
    transcript('accepted', 1, 'queued message')
    reconcileQueueWithEntries('tab')
    expect(localQueue.value.has('tab')).toBe(false)
    receiveSubmission('tab', receipt)
    expect(localQueue.value.has('tab')).toBe(false)
  })

  it('drops a /resume queue item on its server completion receipt, though the view moved to another transcript', () => {
    transcript('old', 40, 'before clear')
    const id = 'resume-1'
    const text = '/resume 0b6e1f1c-5a8a-4c4e-9d43-3f6a3c1f2b10'
    receiveSubmission('tab', {
      id,
      text,
      state: 'fallback',
      cancelable: false,
      createdAt: 1,
    })
    expect(localQueue.value.get('tab')?.map((item) => item.id)).toEqual([id])
    // The resumed transcript: older rows, below the old watermark, no /resume row.
    transcript('resumed', 3, 'hello one')
    reconcileQueueWithEntries('tab')
    expect(localQueue.value.get('tab')?.map((item) => item.id)).toEqual([id])
    receiveSubmission('tab', {
      id,
      text,
      state: 'fallback',
      cancelable: false,
      committed: true,
      createdAt: 1,
    })
    expect(localQueue.value.has('tab')).toBe(false)
    // Replayed after a reattach: the settled command never comes back.
    receiveSubmission('tab', {
      id,
      text,
      state: 'fallback',
      cancelable: false,
      committed: true,
      createdAt: 1,
    })
    expect(localQueue.value.has('tab')).toBe(false)
  })

  it('never enqueues a terminal command first seen already completed', () => {
    receiveSubmission('tab', {
      id: 'replayed',
      text: '/clear',
      state: 'fallback',
      committed: true,
    })
    expect(localQueue.value.has('tab')).toBe(false)
  })

  it('restores the host cursor and leaves acceptance to the host', () => {
    transcript('accepted', 11, 'queued message')
    receiveSubmission('tab', {
      id: 'fallback',
      text: 'queued message',
      state: 'fallback',
      fallbackQueue: { afterOrd: 10, enqueuedAt: 123 },
    })
    expect(localQueue.value.get('tab')?.[0]).toMatchObject({
      id: 'fallback',
      afterOrd: 10,
      enqueuedAt: 123,
      hostOwned: true,
    })
    receiveSubmission('tab', {
      id: 'fallback',
      state: 'fallback',
      fallbackQueue: { afterOrd: 10, enqueuedAt: 123, consumed: true },
    })
    expect(localQueue.value.has('tab')).toBe(false)
  })

  it('does not reuse a consumed host row for the next identical pending message', () => {
    transcript('accepted', 11, 'same queued message')
    receiveSubmission('tab', {
      id: 'first',
      text: 'same queued message',
      state: 'fallback',
      fallbackQueue: { afterOrd: 10, enqueuedAt: 123, consumed: true },
    })
    receiveSubmission('tab', {
      id: 'second',
      text: 'same queued message',
      state: 'fallback',
      fallbackQueue: { afterOrd: 10, enqueuedAt: 124 },
    })
    reconcileQueueWithEntries('tab')
    expect(localQueue.value.get('tab')?.map((item) => item.id)).toEqual(['second'])
  })

  it('honors host consumption even when the accepted row is outside the replay window', () => {
    const receipt = {
      id: 'fallback',
      text: 'queued message',
      state: 'fallback' as const,
      fallbackQueue: { afterOrd: 10, enqueuedAt: 123 },
    }
    receiveSubmission('tab', receipt)
    expect(localQueue.value.get('tab')?.[0].enqueuedAt).toBe(123)
    receiveSubmission('tab', {
      ...receipt,
      fallbackQueue: { ...receipt.fallbackQueue, consumed: true },
    })
    expect(localQueue.value.has('tab')).toBe(false)
    // New page with no prior receipt or transcript state.
    submissions.value = new Map()
    receiveSubmission('tab', {
      ...receipt,
      fallbackQueue: { ...receipt.fallbackQueue, consumed: true },
    })
    expect(localQueue.value.has('tab')).toBe(false)
  })

  it('retains host display dismissal across late receipts and a fresh page without cancelling delivery', () => {
    const receipt = {
      id: 'fallback',
      text: 'restore in composer',
      state: 'fallback' as const,
      fallbackQueue: { afterOrd: 10, enqueuedAt: 123 },
    }
    receiveSubmission('tab', receipt)
    expect(localQueue.value.has('tab')).toBe(true)
    receiveSubmission('tab', {
      ...receipt,
      fallbackQueue: { ...receipt.fallbackQueue, dismissed: true },
    })
    expect(localQueue.value.has('tab')).toBe(false)
    receiveSubmission('tab', receipt)
    expect(submissions.value.get('tab')![0].fallbackQueue?.dismissed).toBe(true)
    expect(submissions.value.get('tab')![0].state).toBe('fallback')
    submissions.value = new Map()
    receiveSubmission('tab', {
      ...receipt,
      fallbackQueue: { ...receipt.fallbackQueue, dismissed: true },
    })
    receiveSubmission('tab', receipt)
    expect(localQueue.value.has('tab')).toBe(false)
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)).toEqual([])
  })
})

describe('stale pending receipts settle from the transcript', () => {
  it('retains the sender until its first final receipt and ignores late queued updates', () => {
    storage.removeItem('input-draft:tab')
    const id = optimisticSubmission('tab', 'my pending command')
    for (let i = 0; i < 300; i++)
      receiveSubmission('tab', {
        id: `foreign-${i}`,
        text: 'other',
        state: 'cancelled',
      })
    const refusal = {
      id,
      state: 'cancelled' as const,
      rejected: true,
      snapshot: true,
    }
    receiveSubmission('tab', refusal)
    expect(storage.getItem('input-draft:tab')).toBeNull()
    storage.removeItem('input-draft:tab')
    receiveSubmission('tab', { id, state: 'queued' })
    receiveSubmission('tab', refusal)
    expect(storage.getItem('input-draft:tab')).toBeNull()
  })
  const user = (uuid: string, text: string, extra: Partial<JsonlEntryData> = {}): JsonlEntryData =>
    ({
      type: 'user',
      uuid,
      message: { role: 'user', content: text },
      ...extra,
    }) as JsonlEntryData
  const pending = () =>
    pendingSubmissionRows(jsonlEntriesByTab.value.get('tab') ?? [], submissions.value.get('tab') ?? []).map(
      (row) => row.submissionId,
    )
  const append = (...rows: JsonlEntryData[]) => {
    jsonlEntriesByTab.value = new Map([['tab', [...(jsonlEntriesByTab.value.get('tab') ?? []), ...rows]]])
    noteSubmissionRows('tab', rows)
  }
  const t0 = Date.parse('2026-11-10T10:00:00Z')

  it.each(['receipt', 'transcript'])('removes a confirmed fallback regardless of which arrived first: %s', (first) => {
    const id = optimisticSubmission('tab', 'repeat', {
      text: 'repeat',
      attachments: [],
    })
    const receipt = {
      id,
      uuid: 'confirmed',
      state: 'fallback' as const,
      fallbackQueue: { afterOrd: 0, enqueuedAt: t0 },
    }
    if (first === 'transcript') append(user('confirmed', 'repeat', { _ord: 1 }))
    receiveSubmission('tab', receipt)
    if (first === 'receipt') {
      expect(
        localQueue
          .peek()
          .get('tab')
          ?.map((item) => item.id),
      ).toEqual([id])
      append(user('confirmed', 'repeat', { _ord: 1 }))
    }
    const item = submissions.peek().get('tab')![0]!
    expect(item.committed).toBe(true)
    expect(item.draft).toBeUndefined()
    expect(localQueue.peek().has('tab')).toBe(false)
  })

  it('releases the attachment draft on transcript confirmation and ignores a late refusal', () => {
    storage.removeItem('input-draft:tab')
    const draft = {
      text: 'receipt after reconnect',
      attachments: [{ path: '/workspace/image.png', name: 'image.png', ext: 'png' }],
    }
    const id = optimisticSubmission('tab', draft.text, draft)
    receiveSubmission('tab', { id, state: 'uncertain', createdAt: t0 })
    expect(submissions.peek().get('tab')![0]!.draft).toEqual(draft)
    append(
      user('confirmed', draft.text, {
        _ord: 1,
        timestamp: new Date(t0 + 500).toISOString(),
      }),
    )
    expect(submissions.peek().get('tab')![0]!.committed).toBe(true)
    expect(submissions.peek().get('tab')![0]!.draft).toBeUndefined()
    const late = { id, state: 'cancelled' as const, rejected: true }
    expect(shouldToastDelivery(late, submissions.peek().get('tab')![0])).toBe(false)
    receiveSubmission('tab', late)
    expect(storage.getItem('input-draft:tab')).toBeNull()
    expect(submissions.peek().get('tab')![0]!.rejected).toBeFalsy()
  })

  it('checks the newest transcript row first when a UUID arrives late', () => {
    const id = optimisticSubmission('tab', 'recent')
    const old = user('old', 'old')
    Object.defineProperty(old, 'uuid', {
      get() {
        throw new Error('visited older row')
      },
    })
    jsonlEntriesByTab.value = new Map([['tab', [old, user('recent', 'recent')]]])
    receiveSubmission('tab', { id, state: 'read', uuid: 'recent' })
    expect(submissions.peek().get('tab')![0]!.committed).toBe(true)
  })

  it('leaves an identical replay row claimed by the host out of a second receipt', () => {
    const queue = { afterOrd: 0, enqueuedAt: t0 }
    receiveSubmission('tab', {
      id: 'one',
      state: 'fallback',
      text: 'again',
      fallbackQueue: { ...queue, consumed: true },
    })
    receiveSubmission('tab', {
      id: 'two',
      state: 'uncertain',
      text: 'again',
      fallbackQueue: queue,
    })
    append(user('first', 'again', { _ord: 1 }))
    expect(pending()).toEqual(['two'])
    receiveSubmission('tab', {
      id: 'two',
      state: 'uncertain',
      committed: true,
    })
    expect(pending()).toEqual([])
  })

  it('drops an unconfirmed bubble once the CLI wrote the same prompt after it', () => {
    receiveSubmission('tab', {
      id: 'u',
      text: 'do not touch the role',
      state: 'uncertain',
      createdAt: t0,
    })
    expect(pending()).toEqual(['u'])
    append(
      user('row', 'do not touch the role', {
        timestamp: new Date(t0 + 500).toISOString(),
      }),
    )
    expect(pending()).toEqual([])
  })

  it('turns a queued receipt the restarted server forgot into a dismissible one, then settles it', () => {
    receiveSubmission('tab', {
      id: 'lost',
      text: 'queued before restart',
      state: 'queued',
      cancelable: true,
      createdAt: t0,
    })
    receiveSubmission('tab', {
      id: 'kept',
      text: 'still tracked',
      state: 'queued',
      cancelable: true,
      createdAt: t0,
    })
    receiveSubmission('tab', { id: '', known: ['kept'] })
    const [lost, kept] = submissions.value.get('tab')!
    expect(lost).toMatchObject({ state: 'uncertain', cancelable: false })
    expect(lost.warning).toMatch(/no longer tracks/)
    expect(kept).toMatchObject({ state: 'queued', cancelable: true })
    append(
      user('row', 'queued before restart', {
        timestamp: new Date(t0 + 60_000).toISOString(),
      }),
    )
    expect(pending()).toEqual(['kept'])
  })

  it('does not call a message lost by a list that passed it on its way to the host', () => {
    const id = optimisticSubmission('tab', 'just sent')
    receiveSubmission('tab', { id: '', known: [] })
    expect(submissions.value.get('tab')![0]).toMatchObject({ state: 'queued', cancelable: true })
    expect(submissions.value.get('tab')![0].warning).toBeUndefined()
    // The host has it from here on: the lists it sends count.
    receiveSubmission('tab', { id, text: 'just sent', state: 'queued', cancelable: true })
    receiveSubmission('tab', { id: '', known: [id] })
    expect(submissions.value.get('tab')![0].state).toBe('queued')
    receiveSubmission('tab', { id: '', known: [] })
    expect(submissions.value.get('tab')![0].state).toBe('uncertain')
  })
  it('never lets an older identical prompt confirm a new receipt', () => {
    jsonlEntriesByTab.value = new Map([
      [
        'tab',
        [
          user('old', 'again', {
            timestamp: new Date(t0 - 60_000).toISOString(),
          }),
        ],
      ],
    ])
    receiveSubmission('tab', {
      id: 'new',
      text: 'again',
      state: 'uncertain',
      createdAt: t0,
    })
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

  it('uses submission order when only the later identical receipt has a server time', () => {
    receiveSubmission('tab', { id: 'first', text: 'same', state: 'uncertain' })
    receiveSubmission('tab', {
      id: 'second',
      text: 'same',
      state: 'uncertain',
      createdAt: t0,
    })
    append(
      user('stored', 'same', {
        _ord: 1,
        timestamp: new Date(t0).toISOString(),
      }),
    )
    expect(pending()).toEqual(['second'])
  })

  it('confirms identical prompts one row each', () => {
    for (const id of ['a', 'b'])
      receiveSubmission('tab', {
        id,
        text: 'same',
        state: 'uncertain',
        createdAt: t0,
      })
    append(user('r1', 'same', { timestamp: new Date(t0 + 1).toISOString() }))
    expect(pending()).toEqual(['b'])
    append(user('r2', 'same', { timestamp: new Date(t0 + 2).toISOString() }))
    expect(pending()).toEqual([])
  })
})

it('shows an addressed action rejection without reviving a completed submission', () => {
  receiveSubmission('tab', {
    id: 'done',
    state: 'read',
    committed: true,
    localResponse: 'captured answer',
  })
  const rejection = {
    id: 'done',
    actionRejected: true,
    warning: 'The dialog changed.',
  }
  expect(shouldToastDelivery(rejection, submissions.value.get('tab')![0])).toBe(true)
  expect(shouldToastDelivery({ ...rejection, snapshot: true }, submissions.value.get('tab')![0])).toBe(false)
  receiveSubmission('tab', rejection)
  receiveSubmission('tab', { ...rejection, id: 'unknown' })
  expect(submissions.value.get('tab')).toEqual([
    expect.objectContaining({
      id: 'done',
      state: 'read',
      committed: true,
      localResponse: 'captured answer',
      warning: rejection.warning,
    }),
  ])
})

it('replaces queue actions on every receipt and never retains stale Send now capability', () => {
  const receipt = {
    id: 'capabilities',
    text: 'clarification',
    state: 'queued' as const,
  }
  receiveSubmission('tab', { ...receipt, actions: ['cancel', 'push'] })
  expect(submissions.value.get('tab')![0].actions).toEqual(['cancel', 'push'])
  receiveSubmission('tab', { ...receipt, actions: ['cancel'] })
  expect(submissions.value.get('tab')![0].actions).toEqual(['cancel'])
  receiveSubmission('tab', receipt)
  expect(submissions.value.get('tab')![0].actions).toEqual([])
})

it('shows nothing of a side question whose conversation the chat has left, and keeps it for any lesser word', () => {
  const rows = () => pendingSubmissionRows([], submissions.value.get('tab') ?? []).map((row) => row.message.content)
  const answered = { id: 'side', text: '/btw what is this', state: 'read' as const, committed: true, localResponse: 'a file' }
  receiveSubmission('tab', answered)
  receiveSubmission('tab', { id: 'side', state: 'cancelled', committed: true })
  expect(rows()).toEqual(['/btw what is this', 'a file'])
  receiveSubmission('tab', { id: 'side', state: 'cancelled', committed: true, left: true })
  expect(rows()).toEqual([])
  receiveSubmission('tab', { ...answered, snapshot: true })
  expect(rows()).toEqual([])
})

describe('a command the CLI ran by itself', () => {
  const at = Date.parse('2026-12-22T00:00:05Z')
  const shown = () => mergeSubmissionRows(jsonlEntriesByTab.value.get('tab') ?? [],
    pendingSubmissionRows([], submissions.value.get('tab') ?? [])).map((row) => (row as { message?: { content?: unknown } }).message?.content)
  const arrive = (uuid: string, seconds: number, content: string, type = 'user') => {
    const row = { type, uuid, _ord: seconds, timestamp: new Date(at + seconds * 1000).toISOString(), message: { role: type, content } } as JsonlEntryData
    jsonlEntriesByTab.value = new Map([['tab', [...jsonlEntriesByTab.value.get('tab') ?? [], row]]])
    noteSubmissionRows('tab', [row])
  }
  const run = (text: string, extra = {}) => {
    const id = optimisticSubmission('tab', text)
    receiveSubmission('tab', { id, state: 'sending', createdAt: at })
    receiveSubmission('tab', { id, state: 'fallback', createdAt: at, ...extra })
    return id
  }

  it('stays in the chat when no row of it is stored, where it was sent', () => {
    run('/cost', { committed: true })
    expect(shown()).toEqual(['/cost'])
    arrive('next', 10, 'hello')
    arrive('other', 11, '<command-name>/model</command-name>')
    expect(shown()).toEqual(['/cost', 'hello', '<command-name>/model</command-name>'])
  })

  it('gives its place to the stored row, and does not come back when that row leaves the window', () => {
    const row = '<command-name>/model</command-name>\n<command-args>opus</command-args>'
    run('/model opus', { committed: true })
    arrive('row', 1, row)
    expect(shown()).toEqual([row])
    run('/model opus', { committed: true })
    expect(shown()).toEqual(['/model opus', row])
    jsonlEntriesByTab.value = new Map()
    expect(shown()).toEqual(['/model opus'])
  })

  it('stays while the CLI runs it and is in no queue beside the input; its row takes over when it is done', () => {
    const row = '<command-name>/compact</command-name>'
    arrive('before', 90, 'hello')
    const compact = run('/compact')
    expect(shown()).toContain('/compact')
    expect(localQueue.value.get('tab') ?? []).toEqual([])
    receiveSubmission('tab', { id: compact, state: 'fallback', committed: true })
    expect(shown()).toContain('/compact')
    arrive('row', 91, row)
    expect(shown()).toEqual(['hello', row])
  })

  it('finds its row in the conversation it has started, whose positions start anew', () => {
    const row = '<command-name>/clear</command-name>'
    arrive('old', 900, 'a long conversation')
    run('/clear')
    jsonlEntriesByTab.value = new Map()
    expect(shown()).toEqual(['/clear'])
    arrive('row', 1, row)
    expect(shown()).toEqual([row])
  })

  it('says what became of it: turned down, unknown, or left with its conversation', () => {
    const lost = run('/compact')
    receiveSubmission('tab', { id: lost, state: 'uncertain', warning: 'Session ended before this command completed.', actions: ['dismiss'] })
    expect(pendingSubmissionRows([], submissions.value.get('tab')!)[0]).toMatchObject({ unconfirmedSubmission: true })
    receiveSubmission('tab', { id: lost, state: 'cancelled', committed: true })
    const refused = run('/compact')
    receiveSubmission('tab', { id: refused, state: 'cancelled', rejected: true, warning: 'Nothing to compact' })
    const cost = run('/cost', { committed: true })
    receiveSubmission('tab', { id: cost, state: 'cancelled', committed: true, left: true })
    expect(shown()).toEqual([])
  })
})
