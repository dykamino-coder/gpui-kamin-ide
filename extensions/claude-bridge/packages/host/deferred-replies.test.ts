import { describe, expect, it, vi } from 'vitest'
import { DeferredReplies, MAX_DEFERRED_REPLIES_PER_VIEW } from './deferred-replies'

const entry = (q: DeferredReplies<object>, view: object, id: number) => ({ ticket: q.reserve(view, 'doc', id)!, frame: { kind: 'invoke-reply', id }, flushed: vi.fn() })

describe('DeferredReplies', () => {
  it('returns held replies oldest first and empties the view', () => {
    const q = new DeferredReplies<object>()
    const view = {}
    q.defer(view, entry(q, view, 1)); q.defer(view, entry(q, view, 2))
    expect(q.take(view).map(e => e.frame.id)).toEqual([1, 2])
    expect(q.size(view)).toBe(0)
  })
  it('keeps views apart and forgets a torn-down view', () => {
    const q = new DeferredReplies<object>()
    const a = {}; const b = {}
    q.defer(a, entry(q, a, 1)); q.defer(b, entry(q, b, 2))
    q.forget(a)
    expect(q.size(a)).toBe(0)
    expect(q.take(b).map(e => e.frame.id)).toEqual([2])
  })
  it('puts undelivered replies back in front of newer ones', () => {
    const q = new DeferredReplies<object>()
    const view = {}
    const first = [entry(q, view, 1), entry(q, view, 2)]
    q.defer(view, entry(q, view, 3))
    q.restore(view, first)
    expect(q.take(view).map(e => e.frame.id)).toEqual([1, 2, 3])
  })
  it('rejects admission over the cap without evicting accepted work', () => {
    const q = new DeferredReplies<object>()
    const view = {}
    for (let i = 1; i <= MAX_DEFERRED_REPLIES_PER_VIEW; i++) q.defer(view, entry(q, view, i))
    expect(q.reserve(view, 'doc', MAX_DEFERRED_REPLIES_PER_VIEW + 1)).toBeUndefined()
    expect(q.size(view)).toBe(MAX_DEFERRED_REPLIES_PER_VIEW)
    expect(q.take(view)[0].frame.id).toBe(1)
  })
})
