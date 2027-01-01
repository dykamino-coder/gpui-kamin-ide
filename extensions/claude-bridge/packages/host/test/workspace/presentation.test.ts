import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WorkspacePresentation } from '../../presentation.js'

for (const local of [true, false]) for (const snapshot of [true, false])
test(`host retains refusal as a snapshot without restoring browser drafts (local=${local}, snapshot=${snapshot})`, () => {
  const state = new WorkspacePresentation(() => {})
  const refusal = { kind: 'event', channel: 'session:submission',
    args: ['tab', { id: 'rejected', text: 'one\ntwo\nthree\nfour', state: 'cancelled', rejected: true, snapshot }] } as const
  if (local) state.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab', refusal.args[1].text, 'rejected'] })
  state.observe({ ...refusal, args: [...refusal.args] })
  state.observe({ ...refusal, args: [...refusal.args] })
  state.snapshot(); state.snapshot()
  // The host has no draft writer: only the originating browser can decide
  // whether it saw a live outcome. Reconnects replay terminal state as snapshots.
  state.observe({ ...refusal, args: ['tab', { ...refusal.args[1], snapshot: false }] })
  assert.ok(state.snapshot().filter(frame => frame.channel === 'session:submission').every(frame => (frame.args as any)[1].snapshot))
  state.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab', 'cancelled text', 'cancelled'] })
  state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { id: 'cancelled', state: 'cancelled' }] })
  state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { ...refusal.args[1], id: 'cancelled' }] })
  assert.ok(state.snapshot().filter(frame => frame.channel === 'session:submission').every(frame => (frame.args as any)[1].snapshot))
})

test('INC-2026-0077 clears a resolved permission across views before transport acknowledgement', () => {
  const events: any[] = []
  const state = new WorkspacePresentation((channel, ...args) => events.push({ channel, args }))
  state.observe({ kind: 'event', channel: 'permission-request', args: ['tab', { requestId: 'pending' }] })
  state.observe({ kind: 'event', channel: 'permission-request', args: ['other-tab', { requestId: 'other' }] })
  state.observe({ kind: 'event', channel: 'permission-resolved', args: ['wrong-tab', { requestId: 'pending' }] })
  assert.equal(events.length, 0)
  state.observe({ kind: 'event', channel: 'permission-resolved', args: ['tab', { requestId: 'pending' }] })
  state.observe({ kind: 'event', channel: 'permission-resolved', args: ['tab', { requestId: 'pending' }] })
  assert.deepEqual(events, [{ channel: 'workspace:question-resolved', args: ['pending', 'tab', 'permission-request'] }])
  assert.deepEqual(state.snapshot().filter(frame => frame.channel === 'permission-request').map(frame => (frame.args as any)[1].requestId), ['other'])
  assert.equal(state.accept({ kind: 'send', channel: 'permission-response', args: ['pending', 'allow_once'] }), false)
})

test('host retains prompts and receipts, resolves them across views and never repeats accepted text', () => {
  const events: any[] = []
  const state = new WorkspacePresentation((channel, ...args) => {
    const frame = { kind: 'event', channel, args }
    events.push(frame)
    state.observe(frame)
  })
  const send = { kind: 'send', channel: 'pty-submit-text', args: ['tab', 'once', 'identity'] } as const
  assert.equal(state.accept({ ...send, args: [...send.args] }), true)
  assert.equal(state.accept({ ...send, args: [...send.args] }), false)
  assert.throws(() => state.accept({ ...send, args: ['tab', 'different', 'identity'] }), /identity/)
  state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { id: 'identity', state: 'native' }] })
  state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { capable: true }] })
  state.observe({ kind: 'event', channel: 'permission-request', args: ['tab', { requestId: 'permission', toolName: 'Bash' }] })
  state.observe({ kind: 'event', channel: 'mcp-activity', args: ['tab', { requestId: 'permission', status: 'pending' }] })
  assert.ok(state.snapshot().some(frame => frame.channel === 'permission-request'))
  assert.deepEqual((state.snapshot().find(frame => frame.channel === 'session:submission' && (frame.args as any)[1].id)?.args as any)[1],
    { id: 'identity', text: 'once', state: 'native', cancelable: true, snapshot: true,
      createdAt: (events[0].args[1] as any).fallbackQueue.enqueuedAt,
      fallbackQueue: { afterOrd: -1, enqueuedAt: (events[0].args[1] as any).fallbackQueue.enqueuedAt } })
  assert.equal(state.accept({ kind: 'send', channel: 'permission-response', args: ['permission', 'allow_once' satisfies import('@kamin/bridge-contracts/permission-policy').PermissionDecision] }), true)
  assert.equal(state.accept({ kind: 'send', channel: 'permission-response', args: ['permission', 'deny'] }), false)
  assert.equal(state.snapshot().some(frame => frame.channel === 'permission-request'), false)
  // The card stays until its recipient settles it.
  assert.equal(events.filter(frame => frame.channel === 'workspace:question-resolved').length, 0)
  state.observe({ kind: 'event', channel: 'mcp-activity', args: ['tab', { requestId: 'permission', status: 'completed' }] })
  assert.equal(events.filter(frame => frame.channel === 'workspace:question-resolved').length, 1)
  assert.equal(state.snapshot().some(frame => frame.channel === 'mcp-activity'), false)
  state.observe({ kind: 'event', channel: 'tab:closed', args: ['tab'] })
  assert.deepEqual(state.snapshot(), [])
  state.observe({ kind: 'event', channel: 'permission-request', args: ['another-tab', { requestId: 'disconnected' }] })
  state.forgetSessions()
  assert.deepEqual(state.snapshot(), [])
})

test('fallback receipts retain ingress cursor and consumption with zero views and trimmed history', () => {
  let entries: any[] = [{ type: 'user', uuid: 'old', _ord: 10, message: { content: 'repeat this message' } }]
  const state = new WorkspacePresentation((channel, ...args) => state.observe({ kind: 'event', channel, args }), () => entries)
  const receipt = (id: string) => (state.snapshot().find(frame => frame.channel === 'session:submission' && (frame.args as any)[1].id === id)!.args as any)[1]
  for (const id of ['first', 'second']) {
    state.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab', 'repeat this message', id] })
    state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { id, state: 'fallback' }] })
    assert.equal(receipt(id).fallbackQueue.afterOrd, 10)
    assert.equal(receipt(id).fallbackQueue.consumed, undefined, 'Historical matching prose must not consume a new queue item')
  }
  entries = [{ type: 'user', uuid: 'new-one', _ord: 11, message: { content: 'repeat this message' } }]
  const observe = () => state.observe({ kind: 'event', channel: 'jsonl-entries', args: ['tab', entries] })
  observe()
  assert.equal(receipt('first').fallbackQueue.consumed, true)
  assert.equal(receipt('second').fallbackQueue.consumed, undefined)
  observe()
  assert.equal(receipt('second').fallbackQueue.consumed, undefined, 'A repeated JSONL batch cannot accept identical prose twice')
  entries = [{ type: 'attachment', uuid: 'new-two', _ord: 12, attachment: { type: 'queued_command', prompt: 'repeat this message' } }]
  observe()
  assert.equal(receipt('second').fallbackQueue.consumed, true)
  entries = [] // A later page may have no matching transcript row left to replay.
  assert.ok(['first', 'second'].every(id => receipt(id).fallbackQueue.consumed))
  assert.equal(state.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab', 'repeat this message', 'first'] }), false)
  state.observe({ kind: 'event', channel: 'tab:closed', args: ['tab'] })
  assert.deepEqual(state.snapshot(), [])
})

test('an engine switch drops the queued items of the previous agent on every page', () => {
  const entries: any[] = [{ type: 'user', uuid: 'old', _ord: 40, message: { content: 'earlier' } }]
  const state = new WorkspacePresentation((channel, ...args) => state.observe({ kind: 'event', channel, args }), () => entries)
  const receipt = (id: string) => (state.snapshot().find(frame => frame.channel === 'session:submission' && (frame.args as any)[1].id === id)!.args as any)[1]
  state.observe({ kind: 'event', channel: 'session-restarted', args: ['tab', { engine: 'claude' }] })
  state.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab', 'answered before the switch', 'q1'] })
  state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { id: 'q1', state: 'fallback' }] })
  state.observe({ kind: 'event', channel: 'session-restarted', args: ['tab', { engine: 'claude', model: 'opus' }] })
  assert.equal(receipt('q1').fallbackQueue.dismissed, undefined, 'A model change on the same agent keeps the queue')
  state.observe({ kind: 'event', channel: 'session-restarted', args: ['tab', { engine: 'codex' }] })
  assert.equal(receipt('q1').fallbackQueue.dismissed, true)
})

test('first engine switch after tab:created dismisses pending fallback queue items', () => {
  const state = new WorkspacePresentation((channel, ...args) => state.observe({ kind: 'event', channel, args }))
  const receipt = (id: string) =>
    (state.snapshot().find(frame => frame.channel === 'session:submission' && (frame.args as any)[1]?.id === id)!.args as any)[1]
  state.observe({ kind: 'event', channel: 'tab:created', args: [{ id: 'tab', engine: 'antigravity' }] })
  state.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab', '/compact', 'cmd-1'] })
  state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { id: 'cmd-1', text: '/compact', state: 'fallback' }] })
  assert.equal(receipt('cmd-1').fallbackQueue.dismissed, undefined)
  state.observe({ kind: 'event', channel: 'session-restarted', args: ['tab', { engine: 'claude' }] })
  assert.equal(receipt('cmd-1').fallbackQueue.dismissed, true)
})
test('JSONL arriving before fallback is reconciled from the shared cache', () => {
  let entries: any[] = []
  const state = new WorkspacePresentation((channel, ...args) => state.observe({ kind: 'event', channel, args }), () => entries)
  state.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab', 'late fallback receipt', 'id'] })
  entries = [{ type: 'user', uuid: 'stored', _ord: 1, message: { content: 'late fallback receipt' } }]
  state.observe({ kind: 'event', channel: 'jsonl-entries', args: ['tab', entries] })
  state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { id: 'id', state: 'fallback' }] })
  assert.equal((state.snapshot()[0].args as any)[1].fallbackQueue.consumed, true)
})

test('a server completion receipt consumes a /resume queue item no transcript row can match', () => {
  let entries: any[] = [{ type: 'user', uuid: 'old', _ord: 40, message: { content: 'before clear' } }]
  const state = new WorkspacePresentation((channel, ...args) => state.observe({ kind: 'event', channel, args }), () => entries)
  const text = '/resume 0b6e1f1c-5a8a-4c4e-9d43-3f6a3c1f2b10'
  state.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab', text, 'resume'] })
  state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { id: 'resume', text, state: 'fallback', cancelable: false }] })
  entries = [{ type: 'user', uuid: 'resumed', _ord: 3, message: { content: 'hello one' } }]
  state.observe({ kind: 'event', channel: 'jsonl-entries', args: ['tab', entries] })
  assert.equal((state.snapshot()[0].args as any)[1].fallbackQueue.consumed, undefined)
  state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { id: 'resume', text, state: 'fallback', cancelable: false, committed: true }] })
  const receipt = (state.snapshot()[0].args as any)[1]
  assert.equal(receipt.fallbackQueue.consumed, true)
  assert.equal(receipt.committed, true)
})

test('native receipt commitment survives zero views and transcript eviction in either event order', () => {
  for (const order of ['receipt-first', 'row-first']) {
    let entries: any[] = []
    const events: any[] = []
    const state = new WorkspacePresentation((channel, ...args) => {
      events.push({ channel, args })
      state.observe({ kind: 'event', channel, args })
    }, () => entries)
    const receipt = () => (state.snapshot().find(frame => frame.channel === 'session:submission')!.args as any)[1]
    state.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab', 'same prose', 'id'] })
    const native = () => state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { id: 'id', state: 'read', uuid: 'stored' }] })
    if (order === 'receipt-first') native()
    // Equal prose and a different session's UUID cannot commit this receipt.
    state.observe({ kind: 'event', channel: 'jsonl-entries', args: ['other', [{ type: 'user', uuid: 'stored' }]] })
    state.observe({ kind: 'event', channel: 'jsonl-entries', args: ['tab', [{ type: 'user', uuid: 'different', message: { content: 'same prose' } }]] })
    assert.notEqual(receipt().committed, true)
    entries = [{ type: 'user', uuid: 'stored', message: { content: 'same prose' } }]
    state.observe({ kind: 'event', channel: 'jsonl-entries', args: ['tab', entries] })
    if (order === 'row-first') native()
    assert.equal(receipt().committed, true, order)
    entries = []
    native() // Late duplicate receipts must never undo host commitment.
    assert.equal(receipt().committed, true)
    assert.equal(events.filter(frame => frame.args[1]?.committed).length, 1)
    state.observe({ kind: 'event', channel: 'tab:closed', args: ['tab'] })
    assert.deepEqual(state.snapshot(), [])
  }
})

test('Escape dismisses only selected queue displays and retains delivery matching across pages', () => {
  const state = new WorkspacePresentation((channel, ...args) => state.observe({ kind: 'event', channel, args }))
  const receipt = (tab: string, id: string) => (state.snapshot().find(frame => frame.channel === 'session:submission'
    && (frame.args as any)[0] === tab && (frame.args as any)[1].id === id)!.args as any)[1]
  for (const tab of ['tab', 'other']) for (const id of ['first', 'second']) {
    state.accept({ kind: 'send', channel: 'pty-submit-text', args: [tab, 'same queued text', id] })
    state.observe({ kind: 'event', channel: 'session:submission', args: [tab, { id, state: 'fallback' }] })
  }
  // A plain Stop interrupts without restoring any queue text.
  state.accept({ kind: 'send', channel: 'session:interrupt', args: ['tab'] })
  assert.equal(receipt('tab', 'first').fallbackQueue.dismissed, undefined)
  state.accept({ kind: 'send', channel: 'session:interrupt', args: ['tab', ['first', 'unknown', 42]] })
  assert.equal(receipt('tab', 'first').fallbackQueue.dismissed, true)
  assert.equal(receipt('tab', 'first').state, 'fallback', 'Display dismissal is not CLI delivery cancellation')
  assert.equal(receipt('tab', 'second').fallbackQueue.dismissed, undefined)
  assert.equal(receipt('other', 'first').fallbackQueue.dismissed, undefined)
  // A late duplicate cannot reset host-owned dismissal, even with old metadata.
  const queue = receipt('tab', 'first').fallbackQueue
  state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { id: 'first', state: 'fallback',
    fallbackQueue: { afterOrd: queue.afterOrd, enqueuedAt: queue.enqueuedAt } }] })
  assert.equal(receipt('tab', 'first').fallbackQueue.dismissed, true)
  state.observe({ kind: 'event', channel: 'jsonl-entries', args: ['tab', [{ type: 'user', uuid: 'accepted-first',
    _ord: 1, message: { content: 'same queued text' } }]] })
  assert.equal(receipt('tab', 'first').fallbackQueue.consumed, true)
  assert.equal(receipt('tab', 'second').fallbackQueue.consumed, undefined, 'Dismissal cannot give its row to a later identical prompt')
  assert.equal(receipt('tab', 'first').fallbackQueue.dismissed, true)
  state.observe({ kind: 'event', channel: 'tab:closed', args: ['tab'] })
  assert.ok(state.snapshot().every(frame => (frame.args as any)[0] !== 'tab'))
})

test('queue dismissal survives fallback arriving after Escape', () => {
  const state = new WorkspacePresentation((channel, ...args) => state.observe({ kind: 'event', channel, args }))
  state.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab', 'pending fallback', 'id'] })
  state.accept({ kind: 'send', channel: 'session:interrupt', args: ['tab', ['id']] })
  state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { id: 'id', state: 'fallback' }] })
  assert.equal((state.snapshot()[0].args as any)[1].fallbackQueue.dismissed, true)
  state.forgetSessions()
  assert.deepEqual(state.snapshot(), [])
})

test('individual queue removal validates atomically, isolates tabs and retains delivery matching', () => {
  const events: any[] = []
  const state = new WorkspacePresentation((channel, ...args) => {
    events.push({ kind: 'event', channel, args })
    state.observe({ kind: 'event', channel, args })
  })
  const remove = (tab: string, ids: unknown) => state.accept({ kind: 'invoke', id: 1, generation: 'test',
    channel: 'workspace:queue-dismiss', args: [tab, ids] })
  const receipt = (tab: string, id: string) => (state.snapshot().find(frame => frame.channel === 'session:submission'
    && (frame.args as any)[0] === tab && (frame.args as any)[1].id === id)!.args as any)[1]
  for (const tab of ['tab', 'other']) for (const id of ['first', 'second']) {
    state.accept({ kind: 'send', channel: 'pty-submit-text', args: [tab, 'same queued text', id] })
    state.observe({ kind: 'event', channel: 'session:submission', args: [tab, { id, state: 'fallback' }] })
  }
  remove('tab', ['first', 'first', 'unknown'])
  assert.equal(receipt('tab', 'first').fallbackQueue.dismissed, true)
  assert.equal(receipt('tab', 'first').state, 'fallback')
  assert.equal(receipt('other', 'first').fallbackQueue.dismissed, undefined)
  assert.equal(receipt('tab', 'second').fallbackQueue.dismissed, undefined)
  for (const ids of [null, 'second', ['second', 42], ['second', 'x'.repeat(1025)], Array(257).fill('second')]) {
    assert.throws(() => remove('tab', ids), /queue item IDs/)
    assert.equal(receipt('tab', 'second').fallbackQueue.dismissed, undefined)
  }
  const count = events.length
  remove('tab', ['first'])
  assert.equal(events.length, count, 'Repeated removal must not rebroadcast or perform another action')
  state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { id: 'first', state: 'fallback' }] })
  assert.equal(receipt('tab', 'first').fallbackQueue.dismissed, true)
  state.observe({ kind: 'event', channel: 'jsonl-entries', args: ['tab', [{ type: 'user', uuid: 'first-row',
    _ord: 1, message: { content: 'same queued text' } }]] })
  assert.equal(receipt('tab', 'first').fallbackQueue.consumed, true)
  assert.equal(receipt('tab', 'second').fallbackQueue.consumed, undefined)
  assert.ok(events.every(frame => frame.channel === 'session:submission'), 'Display removal must only publish receipts')
})

test('receipts the server forgot settle from the transcript instead of hanging forever', () => {
  const t0 = Date.parse('2026-11-10T10:00:00Z')
  let entries: any[] = [{ type: 'user', uuid: 'old', _ord: 3, timestamp: new Date(t0 - 60_000).toISOString(),
    message: { content: 'keep the role as it is' } }]
  const state = new WorkspacePresentation((channel, ...args) => state.observe({ kind: 'event', channel, args }), () => entries)
  const receipt = (id: string) => (state.snapshot().find(frame => frame.channel === 'session:submission' && (frame.args as any)[1].id === id)!.args as any)[1]
  for (const id of ['lost', 'kept']) {
    state.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab', 'keep the role as it is', id] })
    state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { id, state: 'queued', createdAt: t0 }] })
  }
  assert.equal(receipt('lost').committed, undefined, 'An older identical prompt must not confirm a new receipt')
  // Server restarted: its reattach snapshot no longer lists 'lost'.
  state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { id: '', known: ['kept'] }] })
  assert.equal(receipt('lost').state, 'uncertain')
  assert.equal(receipt('lost').cancelable, false)
  assert.match(receipt('lost').warning, /no longer tracks/)
  assert.equal(receipt('kept').state, 'queued')
  entries = [{ type: 'user', uuid: 'live', timestamp: new Date(t0 + 5_000).toISOString(), message: { content: 'keep the role as it is' } }]
  state.observe({ kind: 'event', channel: 'jsonl-entries', args: ['tab', entries] })
  assert.equal(receipt('lost').committed, true)
  assert.equal(receipt('kept').committed, undefined, 'One transcript row confirms one receipt')
  state.observe({ kind: 'event', channel: 'jsonl-entries', args: ['tab', entries] })
  assert.equal(receipt('kept').committed, undefined, 'A repeated batch cannot confirm identical prose twice')
})

test('an answer its chat did not take reopens the question for every page, and the next answer is forwarded', () => {
  const state = new WorkspacePresentation(() => {})
  const pending = () => state.snapshot().map(frame => [frame.channel, (frame.args as any)[0], (frame.args as any)[1].requestId])
  state.observe({ kind: 'event', channel: 'ask-user-question', args: ['a', { requestId: 'q' }] })
  state.observe({ kind: 'event', channel: 'elicitation-request', args: ['a', { requestId: 'e' }] })
  assert.equal(state.accept({ kind: 'send', channel: 'ask-user-response', args: ['q', 'yes', 'a'] }), true)
  assert.equal(state.accept({ kind: 'send', channel: 'elicitation-response', args: ['e', 'accept', {}, 'a'] }), true)
  assert.deepEqual(pending(), [])
  state.observe({ kind: 'event', channel: 'question-undelivered', args: ['a', { requestId: 'q', kind: 'askUser', reason: 'offline' }] })
  state.observe({ kind: 'event', channel: 'question-undelivered', args: ['a', { requestId: 'e', kind: 'elicitation', reason: 'offline' }] })
  assert.deepEqual(pending(), [['ask-user-question', 'a', 'q'], ['elicitation-request', 'a', 'e']])
  assert.equal(state.accept({ kind: 'send', channel: 'ask-user-response', args: ['q', 'yes', 'a'] }), true)
  assert.equal(state.accept({ kind: 'send', channel: 'elicitation-response', args: ['e', 'accept', {}, 'a'] }), true)
})

test('question cards are kept per tab until the recipient settles them, and a closed tab drops its own', () => {
  const events: any[] = []
  const state = new WorkspacePresentation((channel, ...args) => events.push({ channel, args }))
  const resolved = () => events.filter(frame => frame.channel === 'workspace:question-resolved').map(frame => frame.args)
  const pending = () => state.snapshot().map(frame => [frame.channel, (frame.args as any)[0], (frame.args as any)[1].requestId])
  state.observe({ kind: 'event', channel: 'ask-user-question', args: ['a', { requestId: 'q' }] })
  state.observe({ kind: 'event', channel: 'ask-user-question', args: ['a', { requestId: 'second' }] })
  state.observe({ kind: 'event', channel: 'ask-user-question', args: ['b', { requestId: 'q' }] })
  state.observe({ kind: 'event', channel: 'elicitation-request', args: ['b', { requestId: 'q' }] })
  assert.deepEqual(pending(), [['ask-user-question', 'a', 'q'], ['ask-user-question', 'a', 'second'],
    ['ask-user-question', 'b', 'q'], ['elicitation-request', 'b', 'q']])
  // An old client without a tab must not pick an arbitrary owner.
  assert.equal(state.accept({ kind: 'send', channel: 'ask-user-response', args: ['q', 'ambiguous'] }), false)
  assert.equal(pending().length, 4)
  // The first answer goes to the tab that asked; a second one from another page does not.
  assert.equal(state.accept({ kind: 'send', channel: 'ask-user-response', args: ['q', 'yes', 'b'] }), true)
  assert.equal(state.accept({ kind: 'send', channel: 'ask-user-response', args: ['q', 'no', 'b'] }), false)
  assert.deepEqual(resolved(), [])
  assert.equal(state.accept({ kind: 'send', channel: 'ask-user-response', args: ['q', 'duplicate'] }), false)
  assert.deepEqual(pending(), [['ask-user-question', 'a', 'q'], ['ask-user-question', 'a', 'second'], ['elicitation-request', 'b', 'q']])
  state.observe({ kind: 'event', channel: 'ask-user-resolved', args: ['b', { requestId: 'q' }] })
  assert.deepEqual(resolved(), [['q', 'b', 'ask-user-question']])
  state.accept({ kind: 'send', channel: 'elicitation-response', args: ['q', 'accept', {}, 'b'] })
  state.observe({ kind: 'event', channel: 'elicitation-resolved', args: ['b', { requestId: 'q' }] })
  assert.deepEqual(resolved().at(-1), ['q', 'b', 'elicitation-request'])
  state.observe({ kind: 'event', channel: 'tab:closed', args: ['a'] })
  assert.deepEqual(resolved().slice(2), [['q', 'a', 'ask-user-question'], ['second', 'a', 'ask-user-question']])
  assert.deepEqual(pending(), [])
})
test('transcript batches for one tab cost the same however many receipts other tabs hold', () => {
  const entries: any[] = []
  const run = (others: number) => {
    const state: WorkspacePresentation = new WorkspacePresentation((channel, ...args) => state.observe({ kind: 'event', channel, args }), () => entries)
    for (let i = 0; i < others; i++) state.accept({ kind: 'send', channel: 'pty-submit-text', args: ['other', `text ${i}`, `id-${i}`] })
    state.accept({ kind: 'send', channel: 'pty-submit-text', args: ['busy', 'waiting', 'busy-id'] })
    state.observe({ kind: 'event', channel: 'session:submission', args: ['busy', { id: 'busy-id', state: 'fallback' }] })
    const started = performance.now()
    for (let i = 0; i < 2000; i++) state.observe({ kind: 'event', channel: 'jsonl-entries',
      args: ['busy', [{ type: 'assistant', uuid: `row-${i}`, _ord: i, message: { role: 'assistant', content: 'x' } }]] })
    return performance.now() - started
  }
  run(0)
  const alone = run(0)
  const crowded = run(9000)
  assert.ok(crowded < alone * 5 + 100, `crowded ${crowded.toFixed(0)} ms vs alone ${alone.toFixed(0)} ms`)
})

test('a side question goes from a page that opens later once its chat has left the conversation', () => {
  const state = new WorkspacePresentation(() => {})
  const tell = (receipt: object) =>
    state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { id: 'side', ...receipt }] })
  const held = () => state.snapshot().filter(frame => frame.channel === 'session:submission').map(frame => (frame.args as any)[1])
  const answered = { text: '/btw what is this', state: 'read', committed: true, localResponse: 'a file', afterMessage: 'long' }
  tell(answered)
  assert.equal(held()[0].afterMessage, 'long')
  assert.equal(tell({ state: 'cancelled', committed: true }), false)
  assert.equal(held()[0].state, 'read')
  const left = { state: 'cancelled', committed: true, left: true }
  assert.notEqual(tell(left), false)
  assert.ok(held().every(receipt => receipt.state === 'cancelled' && receipt.left))
  // Said again when the server takes the chat back: no page needs it.
  assert.equal(tell(left), false)
  assert.equal(tell({ ...answered, snapshot: true }), false)
})

test('messages of an earlier run go when the chat leaves their conversation: no transcript would claim them again', () => {
  const state = new WorkspacePresentation((channel, ...args) => { state.observe({ kind: 'event', channel, args }) })
  const tell = (id: string, receipt: object) =>
    state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { id, text: id, ...receipt }] })
  const shown = () => state.snapshot().map(frame => (frame.args as any)[1]).filter(receipt => !receipt?.left).map(receipt => receipt.id)
  tell('message', { state: 'read', committed: true, uuid: 'row' })
  tell('side', { state: 'read', localResponse: 'a file' })
  tell('refused', { state: 'cancelled', rejected: true })
  tell('clear', { state: 'fallback' })
  tell('next', { state: 'queued' })
  const status = (left?: boolean) => state.observe({ kind: 'event', channel: 'jsonl-status',
    args: ['tab', { status: 'searching', compacted: true, ...(left ? { left } : {}) }] })
  // The next journal of the same conversation takes nothing away.
  status()
  assert.deepEqual(shown().slice(0, 2), ['message', 'side'])
  status(true)
  assert.deepEqual(shown().filter(Boolean), ['refused', 'clear', 'next'])
})

test('a view that opens later is told what became of the Stop, before the activity that alone would say it was lost', () => {
  const state = new WorkspacePresentation(() => {})
  const say = (channel: string, ...args: unknown[]) => state.observe({ kind: 'event', channel, args } as any)
  say('session:activity', 'tab', { hookDriven: true, isWorking: true })
  say('session:stop', 'tab', 'lost')
  say('session:stop', 'tab', 'missed')
  assert.deepEqual(state.snapshot().map(frame => [frame.channel, (frame.args as any)[1]]),
    [['session:stop', 'missed'], ['session:activity', { hookDriven: true, isWorking: true }]])
  say('tab:closed', 'tab')
  assert.deepEqual(state.snapshot(), [])
})
