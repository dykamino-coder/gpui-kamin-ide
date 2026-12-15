import { describe, it, expect, beforeEach } from 'vitest'
import { localQueue, enqueueLocal, clearLocalQueue, removeLocalQueueItem, sweepStaleQueue, reconcileQueueWithEntries, dropQueueOnEngineSwitch, consumedRowCount } from './queue'
import { appendJsonlEntries, jsonlEntriesByTab } from './jsonl'
import type { JsonlEntryData } from '../types/jsonl'

const TAB = 't1'
const AFTER = new Date(Date.now() + 1000).toISOString()
let ord = 100
/** Entries carry `_ord` like the server's do; the queue anchors on it. */
function row(o: Record<string, unknown>): Record<string, unknown> {
  return { _ord: ++ord, timestamp: AFTER, ...o }
}

function setEntries(entries: unknown[]): void {
  jsonlEntriesByTab.value = new Map([[TAB, entries as JsonlEntryData[]]])
}
const queued = (): number => localQueue.value.get(TAB)?.length ?? 0

describe('reconcileQueueWithEntries', () => {
  beforeEach(() => {
    clearLocalQueue(TAB)
    jsonlEntriesByTab.value = new Map()
  })

  it('settles an accepted message after a burst of transcript batches', async () => {
    const content = 'a local submission observed in the transcript'
    enqueueLocal(TAB, content)
    appendJsonlEntries(TAB, [{ type: 'user', uuid: 'first', _ord: ++ord, message: { role: 'user', content } }])
    appendJsonlEntries(TAB, [{ type: 'system', uuid: 'second', _ord: ++ord, content: 'notice' }])
    await Promise.resolve()
    expect(queued()).toBe(0)
  })

  it('skips old bodies but keeps their identities across replay', () => {
    const content = 'a repeated prompt with a distinct delivery'
    const old = row({ type: 'user', uuid: 'old' })
    Object.defineProperty(old, 'message', { get() { throw Error('read old body') } })
    setEntries([old])
    enqueueLocal(TAB, content)
    const replay = row({ type: 'user', uuid: 'old', message: { content } })
    setEntries([old, replay])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(1)
    setEntries([old, replay, row({ type: 'user', uuid: 'new', message: { content } })])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(0)
  })

  it('clears an item once the CLI records it as a user message', () => {
    enqueueLocal(TAB, 'уточни где виджет по траншам')
    setEntries([row({ type: 'user', message: { content: 'уточни где виджет по траншам' } })])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(0)
  })

  it('forgets the rows that answered delivered items once nothing older can match', () => {
    const delivered: unknown[] = []
    for (let i = 0; i < 20; i++) {
      enqueueLocal(TAB, `message number ${i} for the queue`)
      delivered.push(row({ type: 'user', message: { content: `message number ${i} for the queue` } }))
      setEntries(delivered)
      reconcileQueueWithEntries(TAB)
    }
    expect(queued()).toBe(0)
    expect(consumedRowCount(TAB)).toBe(0)
    // A repeat of an old text still waits for its own row.
    enqueueLocal(TAB, 'message number 3 for the queue')
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(1)
  })
  it('is not consumed by the PREVIOUS message it was queued behind', () => {
    // Queue a message one second after sending another: the first message's own
    // user row is already in the stream. Matching on timestamps needed slack for
    // clock skew, and that slack let this row eat the new item — the queue
    // widget flashed and emptied straight away.
    setEntries([row({ type: 'user', message: { content: 'первое сообщение, уже принято' } })])
    enqueueLocal(TAB, 'второе сообщение, должно ждать')
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(1)
  })

  it('keeps the item when a routine system notice arrives', () => {
    // "Reloaded skills: 82 skills available" and friends are NOT the CLI
    // accepting the message — treating them as such made queued items vanish
    // from the widget while the CLI was still busy.
    enqueueLocal(TAB, 'уточни где виджет по траншам')
    setEntries([row({ type: 'system', content: 'Reloaded skills: 82 skills available (1 added)' })])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(1)
  })

  it('does not let a slash-command echo consume an unrelated queued item', () => {
    enqueueLocal(TAB, 'совсем другой текст сообщения в очереди')
    setEntries([row({ type: 'system', content: '<command-name>/context</command-name>' })])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(1)
  })

  it('clears a queued slash command when its own echo lands', () => {
    enqueueLocal(TAB, '<command-name>/compact</command-name>')
    setEntries([row({ type: 'system', content: '<command-name>/compact</command-name>' })])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(0)
  })

  it('never lets an empty command-output row consume a queued slash command', () => {
    enqueueLocal(TAB, '/clear')
    enqueueLocal(TAB, '/resume 0b6e1f1c-5a8a-4c4e-9d43-3f6a3c1f2b10')
    setEntries([row({ type: 'user', message: { content: '<local-command-stdout></local-command-stdout>' } })])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(2)
  })

  it('confirms a typed command by the command and arguments the CLI recorded', () => {
    enqueueLocal(TAB, '/model opus')
    enqueueLocal(TAB, '/effort high')
    setEntries([
      row({ type: 'user', message: { content: '<command-name>/effort</command-name>\n<command-message>effort</command-message>\n<command-args>low</command-args>' } }),
      row({ type: 'user', message: { content: '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>opus</command-args>' } }),
      row({ type: 'user', message: { content: '<local-command-stdout>Set model to opus</local-command-stdout>' } }),
    ])
    reconcileQueueWithEntries(TAB)
    expect(localQueue.value.get(TAB)?.map(item => item.content)).toEqual(['/effort high'])
  })

  it.each(['привет', '👍', 'a'.repeat(250) + ' one', '/model ' + 'a'.repeat(250) + ' one'])(
    'keeps distinct prompts pending even with a shared prefix: %s', content => {
      enqueueLocal(TAB, content)
      const other = content.length > 200 ? content.slice(0, -3) + 'two' : 'другой вопрос'
      setEntries([row({ type: 'user', message: { content: other } })])
      reconcileQueueWithEntries(TAB)
      expect(queued()).toBe(1)
      setEntries([row({ type: 'user', message: { content } })])
      reconcileQueueWithEntries(TAB)
      expect(queued()).toBe(0)
    },
  )

  it('does not let a different user message acknowledge an attachment', () => {
    enqueueLocal(TAB, '/tmp/image.png')
    setEntries([row({ type: 'user', message: { content: 'other question' } })])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(1)
    setEntries([row({ type: 'user', message: { content: '[Image #1]' } })])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(0)
  })

  it('rejects tool replies with text and side conversations', () => {
    const content = 'a request only the main thread can accept'
    enqueueLocal(TAB, content)
    setEntries([
      row({ type: 'user', isSidechain: true, message: { content } }),
      row({ type: 'user', agentId: 'agent', message: { content } }),
      row({ type: 'user', message: { content: [{ type: 'text', text: content }, { type: 'tool_result' }] } }),
    ])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(1)
  })

  it('clears an image-only message via the FIFO fallback', () => {
    // The CLI rewrites such prompts, so no text overlap exists — but a real
    // user submission newer than the item still means it was taken.
    enqueueLocal(TAB, 'C:\\Temp\\claude-paste-1784810298099.png')
    setEntries([row({ type: 'user', message: { content: '[Image #1]' } })])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(0)
  })

  it('ignores meta user rows', () => {
    enqueueLocal(TAB, 'сообщение в очереди')
    setEntries([row({ type: 'user', isMeta: true, message: { content: 'caveat' } })])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(1)
  })

  it('ignores tool_result user rows (no text blocks)', () => {
    enqueueLocal(TAB, 'сообщение в очереди')
    setEntries([row({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } })])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(1)
  })

  it('does not let a tool_result accept an image-only submission', () => {
    enqueueLocal(TAB, '/tmp/image.png')
    setEntries([row({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } })])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(1)
  })

  it.each(['remove', 'expire'])('releases finite row claims after %s without touching host items', action => {
    enqueueLocal(TAB, 'same', { id: 'one' })
    enqueueLocal(TAB, 'same', { id: 'two', enqueuedAt: 0 })
    enqueueLocal(TAB, 'same', { id: 'host', hostOwned: true, enqueuedAt: 0 })
    setEntries([row({ type: 'user', uuid: 'first', message: { content: 'same' } })])
    reconcileQueueWithEntries(TAB)
    expect(consumedRowCount(TAB)).toBe(1)
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(2)
    if (action === 'expire') sweepStaleQueue()
    else removeLocalQueueItem(TAB, 'two')
    expect(consumedRowCount(TAB)).toBe(0)
    expect(localQueue.peek().get(TAB)?.map(item => item.id)).toEqual(['host'])
    enqueueLocal(TAB, 'same', { id: 'three' })
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(2)
  })

  it('skips claimed prefixes without skipping rows rejected only by an earlier cutoff', () => {
    for (const [id, afterOrd] of [['first', 0], ['later', 10], ['second', 1]] as const)
      enqueueLocal(TAB, 'repeat', { id, afterOrd })
    setEntries([1, 2].map(_ord => row({ type: 'user', _ord, message: { content: 'repeat' } })))
    reconcileQueueWithEntries(TAB)
    expect(localQueue.peek().get(TAB)?.map(item => item.id)).toEqual(['later'])
  })

  it('counts duplicate rows in one replay only once', () => {
    enqueueLocal(TAB, 'repeat this queued message')
    enqueueLocal(TAB, 'repeat this queued message')
    const accepted = row({ type: 'user', uuid: 'same-row', message: { content: 'repeat this queued message' } })
    setEntries([accepted, accepted])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(1)
  })

  it('is not consumed by an unrelated later user row', () => {
    // The row for the message this item was queued BEHIND is written when that
    // turn starts — after the enqueue — so any "newer than" rule sees it as the
    // acceptance. A message with text of its own must match on that text.
    enqueueLocal(TAB, 'это сообщение должно дождаться своей очереди')
    setEntries([row({ type: 'user', message: { content: 'совершенно другой предыдущий вопрос' } })])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(1)
  })

  it('survives the window being pruned under it', () => {
    // `enforceTabCap` trims the store on every append, so an anchor recorded as
    // an ARRAY POSITION slides out from under the item and its match is never
    // found — it then sat in the widget after the CLI had plainly answered it.
    setEntries([row({ type: 'user', message: { content: 'старая запись' } })])
    enqueueLocal(TAB, 'сообщение в очереди, ждёт ответа')
    // The store is pruned: the old row is gone, a NEWER answer takes its place.
    setEntries([row({ type: 'user', message: { content: 'сообщение в очереди, ждёт ответа' } })])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(0)
  })

  it('clears items accepted as queued_command attachments', () => {
    enqueueLocal(TAB, 'уточни где виджет по траншам')
    setEntries([row({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'уточни где виджет по траншам' } })])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(0)
  })

  it('does not consume two identical queue items from the same replayed user row', () => {
    enqueueLocal(TAB, 'repeat this queued message')
    enqueueLocal(TAB, 'repeat this queued message')
    const accepted = row({ type: 'user', uuid: 'accepted-one', message: { content: 'repeat this queued message' } })
    setEntries([accepted])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(1)
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(1)
    setEntries([accepted, row({ type: 'user', uuid: 'accepted-two', message: { content: 'repeat this queued message' } })])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(0)
  })

  it('counts a multi-block user message as one accepted submission', () => {
    enqueueLocal(TAB, 'repeat this queued message')
    enqueueLocal(TAB, 'repeat this queued message')
    setEntries([row({ type: 'user', message: { content: [
      { type: 'text', text: 'repeat this queued message' }, { type: 'text', text: 'repeat this queued message' },
    ] } })])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(1)
  })
})

describe('dropQueueOnEngineSwitch', () => {
  beforeEach(() => {
    clearLocalQueue(TAB)
    jsonlEntriesByTab.value = new Map()
  })

  it('an engine switch takes the previous agent\'s queue off the widget, host-owned items stay', () => {
    setEntries([row({ type: 'user', message: { content: 'first' } })])
    enqueueLocal(TAB, 'answered under positions the replay no longer has')
    enqueueLocal(TAB, 'browser host decides', { hostOwned: true })
    // The server replays the transcript after the switch: positions start over.
    ord = 0
    setEntries([row({ type: 'user', message: { content: 'answered under positions the replay no longer has' } })])
    reconcileQueueWithEntries(TAB)
    expect(queued()).toBe(2)
    dropQueueOnEngineSwitch(TAB)
    expect(localQueue.value.get(TAB)?.map(item => item.content)).toEqual(['browser host decides'])
  })

  it('leaves other tabs alone', () => {
    enqueueLocal('other', 'still queued elsewhere')
    dropQueueOnEngineSwitch(TAB)
    expect(localQueue.value.get('other')?.length).toBe(1)
    clearLocalQueue('other')
  })
})
