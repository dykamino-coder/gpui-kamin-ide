import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SubmissionOutbox } from '../../packages/browser-client/src/submission-outbox.js'
import { ChatRecords } from '../../packages/host/chat-records.js'
import type { Target } from '../../packages/host/submission-journal.js'
import type { SubmissionState } from '../../packages/host/submission-state.js'
import { original } from './fixtures/delivery.js'

const { NativeSubmissions } = await import(new URL('../../packages/host/main/native-submissions.ts', import.meta.url).href)
const cwd = '/test'
const blank = { conversation: '', cwd, engine: 'first', session: 'one' }
const a = { ...blank, conversation: 'a' }
const b = { ...blank, conversation: 'b', session: 'two' }
const next = { ...b, continuedFrom: ['a'], engine: 'next' }

test('the first identity and its successor share the original key until the last reference leaves', () => {
  const catalog = new ChatRecords(() => {})
  const key = catalog.bind('old', blank)!.chatKey!
  assert.equal(catalog.bind('old', a)?.chatKey, key)
  assert.equal(catalog.bind('old', next)?.chatKey, key)
  catalog.close('old')
  const saved = catalog.snapshot(new Set(), ['b'])
  assert.equal(saved.rows.length, 1)
  const after = new ChatRecords(() => {})
  after.load(saved.rows)
  assert.equal(after.bind('fresh', a)?.chatKey, key)
  assert.equal(after.bind('fresh', b)?.chatKey, key)
  after.close('fresh')
  assert.equal(after.snapshot(new Set([key]), []).rows.length, 1)
  const deleted = after.snapshot(new Set(), [])
  assert.equal(deleted.rows.length, 0)
  deleted.saved()
  assert.notEqual(after.bind('fresh', a)?.chatKey, key)
})

for (const when of ['first identity', 'replacement', 'during attempt']) {
  test('a delayed host send keeps its captured key through ' + when, async () => {
    let target: Target = when === 'during attempt' ? a : blank
    let signal!: () => void, resume!: () => void
    const blocked = new Promise<void>(resolve => { signal = resolve })
    const release = new Promise<void>(resolve => { resume = resolve })
    const sent: string[] = [], drafts: unknown[] = []
    const ledger = new NativeSubmissions({
      storageDir: () => '.', config: () => ({}), chat: (id: string) => id, entries: () => [],
      publish() {},
      storage: {
        load: () => ({ submissions: [], consumedRows: [] }),
        async save(state: SubmissionState) {
          if (when === 'during attempt' && state.submissions.some(s => s.delivery?.attempt)) {
            signal()
            await release
          }
        },
      },
      delivery: {
        target: (id: string) => id === 'tab' ? target : blank,
        wake() {}, steer() {}, rescue: () => 'separate',
        send() { sent.push(target.conversation); return true },
        restore(tab: string, items: unknown[]) { drafts.push([tab, items]); return true },
      },
    })
    ledger.restore(new Set(['tab']))
    const change = (route: Target) => {
      target = route
      ledger.observe({ kind: 'event', channel: 'tab:list-changed', args: [[{ id: 'tab' }]] })
    }
    const address = ledger.delivery.capture('tab')
    change(a)
    if (when === 'replacement') change(b)
    const accepting = ledger.submitMessage('tab', 'wire', 'one', { address, source: original, accepted() {} })
    if (when === 'during attempt') {
      await blocked
      change(next)
      ledger.observe({ kind: 'event', channel: 'session-restarted', args: ['tab', { sessionId: 'two' }] })
      resume()
    }
    await accepting
    await ledger.delivery.dispatch('tab', 'one')
    await ledger.flush()
    assert.deepEqual(sent, when === 'first identity' ? ['a'] : [])
    assert.deepEqual(drafts, when === 'first identity' ? [] : [[when === 'replacement' ? 'separate' : 'tab', [original]]])
  })
}

test('missing the first identity cannot send to the next chat or create a second copy', async () => {
  for (const admitted of [true, false]) for (const offline of [true, false]) {
    const catalog = new ChatRecords(() => {})
    const chatKey = catalog.bind('tab', blank)!.chatKey!
    const entries = new Map<string, string>()
    const posts: unknown[] = [], returns: unknown[] = []
    const box = () => new SubmissionOutbox({
      submissionStorage: () => ({
        get length() { return entries.size },
        key: i => [...entries.keys()][i] ?? null, getItem: key => entries.get(key) ?? null,
        setItem: (key, value) => entries.set(key, value), removeItem: key => entries.delete(key),
      }),
      async admission(_tab, _id, address) {
        assert.equal((address as Target).chatKey, chatKey)
        return admitted
      },
      async returnSubmission(args, orphan) { returns.push([args[3], orphan]) },
    }, 'ws://fixture', { submit(args) { posts.push(args) }, action() {}, cancel() {}, buffered: () => 0, restart() {} })
    const opened = (key: string, conversationId?: string) => {
      const page = box()
      page.open('account', () => {})
      page.heard('tab:list-changed', [[{ id: 'tab', cwd, engine: 'first', chatKey: key, conversationId }]])
      page.heard('workspace:snapshot-end')
      return page
    }
    const first = opened(chatKey)
    if (offline) first.stop()
    first.remember('pty-submit-text', ['tab', 'wire', 'one', original])
    first.stop()
    catalog.bind('tab', a)
    const after = opened(catalog.bind('tab', b)!.chatKey!, 'b')
    await new Promise<void>(resolve => setImmediate(resolve))
    after.stop()
    assert.equal(entries.size, 0)
    assert.equal(posts.length, offline ? 0 : 1)
    assert.deepEqual(returns, admitted && !offline ? [] : [[original, true]])
  }
})
