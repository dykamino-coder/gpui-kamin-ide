// The receipt <-> transcript transitions of @kamin/bridge-submissions that
// every client uses: a transcript row settles a pending receipt, and a local
// queue item leaves the queue once a row answers it, one row per send.
import { describe, expect, it } from 'vitest'
import { QueueRowClaims, settleFromTranscript, transcriptHasUuid, type HeldReceipt } from '@kamin/bridge-submissions'

const row = (uuid: string, ord: number, content = 'hello') => ({ type: 'user', uuid, _ord: ord, message: { content } })

describe('settleFromTranscript', () => {
  it('ends the doubt about a message with the row that shows it', () => {
    const doubted: HeldReceipt = { id: 'a', text: 'hi', state: 'uncertain', uuid: 'u1', retryable: true, actions: ['dismiss'], warning: 'lost' }
    const [settled] = settleFromTranscript([doubted], [], [row('u1', 1)]).list
    expect(settled).toMatchObject({ state: 'read', committed: true, retryable: false, actions: [] })
    expect(settled!.warning).toBeUndefined()
  })

  it('settles by the stored UUID of an arrived row and drops the draft', () => {
    const pending: HeldReceipt = { id: 'a', state: 'read', uuid: 'u1', text: 'hello', draft: { text: 'hello' } }
    const other: HeldReceipt = { id: 'b', state: 'queued', text: 'later' }
    const list = [pending, other]
    const { list: next, settled } = settleFromTranscript(list, [], [row('u1', 1)])
    expect(settled).toEqual([pending])
    expect(next[0]).toEqual({ id: 'a', state: 'read', uuid: 'u1', text: 'hello', committed: true })
    expect(next[1]).toBe(other)
  })

  it('settles a receipt the server lost by text, claiming one row per send', () => {
    const lost = (id: string): HeldReceipt => ({ id, state: 'uncertain', text: 'hello', afterOrd: 0, createdAt: 0 })
    const { list: next, settled } = settleFromTranscript([lost('a'), lost('b')], [row('u1', 1)])
    expect(settled.map((item) => item.id)).toEqual(['a'])
    expect(next[0]).toMatchObject({ id: 'a', committed: true, matchedRow: 'uuid:u1' })
    expect(next[1]).toEqual(lost('b'))
  })

  it('returns the same list when the transcript settles nothing', () => {
    const list: HeldReceipt[] = [{ id: 'a', state: 'queued', text: 'hello' }]
    const result = settleFromTranscript(list, [row('u1', 1)], [row('u1', 1)])
    expect(result.list).toBe(list)
    expect(result.settled).toEqual([])
  })

  it('finds a UUID that arrived before its receipt', () => {
    expect(transcriptHasUuid([row('u1', 1), row('u2', 2)], 'u1')).toBe(true)
    expect(transcriptHasUuid([row('u1', 1)], 'u3')).toBe(false)
  })
})

describe('QueueRowClaims', () => {
  const item = (id: string, afterOrd = 0) => ({ id, content: 'hello', enqueuedAt: 1, afterOrd })

  it('lets one row answer one of two identical queued prompts, across batches', () => {
    const claims = new QueueRowClaims()
    const queue = [item('a'), item('b')]
    const remaining = claims.settle('tab', queue, [row('u1', 1)])
    expect(remaining?.map((left) => left.id)).toEqual(['b'])
    expect(claims.count('tab')).toBe(1)
    // The same row replayed answers nothing more.
    expect(claims.settle('tab', remaining!, [row('u1', 1)])).toBeUndefined()
    expect(claims.settle('tab', remaining!, [row('u1', 1), row('u2', 2)])).toEqual([])
  })

  it('forgets rows no pending item can be answered by, and never matches host-owned items', () => {
    const claims = new QueueRowClaims()
    claims.settle('tab', [item('a'), item('b')], [row('u1', 1)])
    expect(claims.count('tab')).toBe(1)
    claims.prune('tab', [item('b', 5)])
    expect(claims.count('tab')).toBe(0)
    expect(claims.settle('tab', [{ ...item('h'), hostOwned: true }], [row('u1', 1)])).toBeUndefined()
    claims.settle('tab', [item('c')], [row('u3', 3)])
    claims.forget('tab')
    expect(claims.count('tab')).toBe(0)
  })
})