import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { SubmissionOutbox } from '../../packages/browser-client/src/submission-outbox.js'
import type { DeliveryPort } from '../../packages/host/host-delivery.js'
import { WorkspaceSubmissionState, type SubmissionState } from '../../packages/host/submission-state.js'
import { flushStateWrites } from '../../packages/host/state-writer.js'

const { NativeSubmissions } = await import(new URL('../../packages/host/main/native-submissions.ts', import.meta.url).href)
const source = { text: 'original', attachments: [{ path: '/fixture/a.txt', name: 'a.txt', ext: 'txt' }] }
const url = 'ws://synthetic.invalid', cwd = '/fixture', engine = 'original', id = 'one'
const tick = () => new Promise<void>(resolve => setImmediate(resolve))

// Project the delivery walk onto the two places that keep a copy across
// process death. Every leaf opens the conversation with a fresh tab id.
function* orders() {
  let layer: string[][] = [['native'], ['native', 'ready'], ['page']]
  while (layer.length) {
    const more: string[][] = []
    for (const steps of layer) {
      const has = (s: string) => steps.includes(s)
      const next = (...events: string[]) => more.push(...events.map(e => [...steps, e]))
      if (has('reopen')) { yield steps; continue }
      if (has('closed')) {
        if (!has('switch') && has('native')) next('switch')
        if (!has('restart')) next('restart')
        next('reopen')
        continue
      }
      if (has('page')) {
        if (steps.length === 1) { next('late', 'offline', 'lost frame', 'lost answer', 'receipt'); continue }
        if (has('late') && steps.length === 2) { next('lost answer', 'receipt'); continue }
        if (has('late') && !has('identity')) { next('identity'); continue }
        if (!has('age')) next('age')
        if (has('offline') || has('lost frame')) next('closed')
        else if (has('accepted') || has('withdrawn') || has('unknown')) next('closed')
        else next('accepted', 'withdrawn', 'unknown')
        continue
      }
      if (!has('identity') && !has('switch')) next('identity')
      if (!has('reserve')) { next('reserve'); continue }
      if (!has('write')) next('write')
      if (has('ready') && has('write') && !has('park') && !has('switch') && !has('sent')) {
        next('sent')
        continue
      }
      if (!has('identity')) {
        if (!has('park') && !has('sent')) next('park')
        continue
      }
      if (!has('switch')) next('switch')
      if (has('write') && steps.indexOf('identity') < steps.indexOf('write') && !has('switch') && !has('park') && !has('sent')) next('sent')
      if (has('sent') && !has('withdrawn') && !has('unknown')) next('withdrawn', 'unknown')
      else next('closed')
    }
    layer = more
  }
}

async function walk(dir: string, order: string[], advance: () => void) {
  const has = (s: string) => order.includes(s)
  const web = has('page')
  const drafts: unknown[] = [], sends: string[] = [], posts: unknown[][] = []
  let active = 'old', conversation = web && !has('late') ? 'chat' : '', profile = 'first'
  let session: string | undefined = web || has('ready') ? 's' : undefined
  const delivery: DeliveryPort = {
    target: tab => tab === active ? { conversation, engine, cwd, session } : undefined,
    send: (_tab, _text, message) => { sends.push(message); return true },
    restore: (tab, items) => {
      assert.equal(tab, active, 'restore targeted an unrelated tab')
      assert.ok(!conversation || conversation === 'chat')
      assert.equal(profile, 'first', 'return crossed an account boundary')
      drafts.push(...items)
      return true
    },
    rescue: () => 'rescue', wake() {}, steer() {},
  }
  const store = () => new WorkspaceSubmissionState(dir, cwd, url, profile)
  function start() {
    const instance = new NativeSubmissions({
      storageDir: () => dir, config: () => ({ serverUrl: url, token: profile }), root: cwd,
      ...(web && { storage: store() }), chat: (tab: string) => tab, entries: () => [], delivery,
      publish: (channel: string, ...args: unknown[]) => instance.observe({ kind: 'event', channel, args }),
    })
    if (web) instance.restore(new Set(active ? [active] : []))
    if (active) instance.bound(active)
    return instance
  }
  let ledger = start()
  const submit = (message = id) => ledger.submitMessage(active, 'wire', message,
    { source: message === id ? source : undefined, draft: undefined, accepted() {} })
  const hear = (channel: string, ...args: unknown[]) => ledger.observe({ kind: 'event', channel, args })
  let write: Promise<boolean> | undefined, finish: ((ids: string[]) => void) | undefined
  const data = new Map<string, string>()
  const disk = {
    get length() { return data.size },
    key: (n: number) => [...data.keys()][n] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) },
  }
  const open = (account = profile) => {
    const page = new SubmissionOutbox({
      submissionStorage: () => disk,
      async returnSubmission(args) { drafts.push(args[3]) },
      async admission(tab, message, address) {
        const sent = (address as { conversationId: string }).conversationId
        return (await ledger.admission(tab, message, { conversation: sent, engine, cwd })).admitted
      },
    }, url, { submit: args => posts.push(args), action() {}, cancel() {}, buffered: () => 0, restart() {} })
    page.open(account, () => {})
    page.heard('tab:list-changed', [[{ id: active, conversationId: conversation, engine, cwd }]])
    page.heard('workspace:snapshot-end')
    return page
  }

  for (const event of order) {
    switch (event) {
      case 'offline': case 'lost frame': case 'lost answer': case 'receipt': {
        const page = open()
        if (has('offline')) page.stop()
        page.remember('pty-submit-text', [active, 'wire', id, source])
        if (has('receipt') || has('lost answer')) {
          assert.equal(posts.length, 1)
          assert.ok(await submit())
          if (has('receipt')) for (const frame of ledger.snapshot()) page.heard(frame.channel, frame.args)
        }
        page.stop()
        break
      }
      case 'identity':
        conversation = 'chat'
        ledger.bound(active)
        hear('tab:list-changed', [{ id: active, conversationId: conversation, engine, cwd }])
        break
      case 'reserve': write = submit(); break
      case 'write': assert.ok(await write); break
      case 'park': ledger.forgetSessions(); session = undefined; break
      case 'sent':
        session = 's'
        await ledger.delivery.dispatch(active, id)
        assert.deepEqual(sends, [id])
        hear('session:submission', active, { id, state: 'sending', sessionId: session })
        break
      case 'accepted': hear('session:submission', active, { id, state: 'read', committed: true, sessionId: session }); break
      case 'switch':
        profile = 'second'
        assert.equal(ledger.submissionDraft(active, id), undefined)
        assert.deepEqual(ledger.snapshot(), [])
        break
      case 'age':
        advance()
        open('second').stop()
        break
      case 'closed': {
        if (session) finish = ledger.delivery.closingQueue(active, session)
        const old = active
        active = ''
        session = undefined
        hear('tab:closed', old)
        if (has('withdrawn')) assert.ok(finish)
        finish?.(has('withdrawn') ? [id] : [])
        if (write) assert.ok(await write)
        await ledger.flush()
        break
      }
      case 'restart': ledger = start(); break
      case 'reopen': {
        if (profile === 'second') {
          active = 'foreign'
          ledger.bound(active)
          await ledger.delivery.dispatch(active, id)
          assert.equal(ledger.submissionDraft(active, id), undefined)
          assert.ok(await submit('other'))
          await ledger.flush()
          hear('tab:closed', active)
          await ledger.flush()
          profile = 'first'
          if (has('restart')) { active = ''; ledger = start() }
        }
        active = 'fresh'
        ledger.bound(active)
        await ledger.delivery.dispatch(active, id)
        if (web) {
          const page = open()
          await tick()
          page.stop()
          assert.equal(data.size, 0)
          assert.equal(posts.length, has('offline') ? 0 : 1)
        }
        await ledger.flush()
        const visible = ledger.submissionDraft(active, id)
        if (has('accepted')) assert.deepEqual(drafts, [])
        else if (has('unknown')) assert.deepEqual(visible, source)
        else assert.deepEqual(drafts.length ? drafts : [visible], [source])
        assert.equal(sends.length, has('sent') || web && !has('offline') && !has('lost frame') ? 1 : 0)
      }
    }
  }
}

test('recover the original source through a new tab after identity, ownership and reply changes', async t => {
  let now = Date.now(), count = 0
  t.mock.method(Date, 'now', () => now)
  // A cloned snapshot per account keeps exhaustive exploration independent
  // of disk speed. Repeat the primary/sibling crossover on real files below.
  const files = new Map<string, SubmissionState>()
  const read = t.mock.method(WorkspaceSubmissionState.prototype, 'load', function(this: { scope: string }) {
    return structuredClone(files.get(this.scope) ?? { submissions: [], consumedRows: [] })
  })
  const save = t.mock.method(WorkspaceSubmissionState.prototype, 'save', async function(this: { scope: string }, state: SubmissionState) {
    files.set(this.scope, structuredClone(state))
  })
  for (const order of orders()) {
    files.clear()
    read.mock.resetCalls()
    save.mock.resetCalls()
    count++
    await walk('.', order, () => { now += 25 * 3600_000 }).catch(cause => {
      throw new Error('Shortest failing order: ' + order.join(' -> '), { cause })
    })
  }
  t.diagnostic(count + ' ownership and reload sequences')
})

for (const outcome of ['withdrawn', 'unknown']) test('both profiles write, then reopen after ' + outcome, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-walk-'))
  t.after(async () => { await flushStateWrites(); fs.rmSync(dir, { recursive: true, maxRetries: 6 }) })
  await walk(dir, ['native', 'ready', 'reserve', 'write', 'sent', 'identity', 'switch', outcome, 'closed', 'restart', 'reopen'], () => {})
})
