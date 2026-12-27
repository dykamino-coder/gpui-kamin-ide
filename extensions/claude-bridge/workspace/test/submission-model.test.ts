import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ReturnMarker } from '../../packages/host/draft-recovery.js'
import { WorkspaceSubmissionState, type SubmissionState } from '../../packages/host/submission-state.js'
import type { DeliveryPort } from '../../packages/host/host-delivery.js'

const { NativeSubmissions } = await import(new URL('../../packages/host/main/native-submissions.ts', import.meta.url).href)
const tab = 'original', other = 'recovery', id = 'one'
const prompt = { text: 'composer', attachments: [{ path: '/fixture/a.txt', name: 'a.txt', ext: 'txt' }] }
const tick = () => new Promise<void>(resolve => setImmediate(resolve))

class Disk {
  file: SubmissionState = { submissions: [], consumedRows: [] }
  unreadable = false
  barrier = false
  first?: (ok: boolean) => void
  marker?: string
  write(state: SubmissionState) {
    const snapshot = structuredClone(state)
    if (!this.barrier) {
      this.file = snapshot
      return Promise.resolve()
    }
    return new Promise<void>((resolve, reject) => {
      assert.ok(!this.first, 'another write adopted a reservation')
      this.first = ok => {
        this.first = undefined
        this.barrier = false
        if (!ok) return reject(new Error('EIO'))
        this.file = snapshot
        resolve()
      }
    })
  }
}

/** One real native ledger per prefix. Control only disk, sockets and the
 * tab directory. A detached host cannot publish to the next incarnation. */
async function walk(order: string[], disk: Disk) {
  let composer = true, accepted = false, acknowledged = false, wire = false
  let open = true, recovery = false, connected = true, session: string | undefined
  let engine = 'original', sends = 0, writes = 0
  let volatileReceipt = false
  let draft: ((ok: boolean) => void) | undefined
  let transfer: ((ids: string[]) => void) | undefined
  let error: unknown, reply: SubmissionState['submissions'][number]['receipt'] | undefined
  const port: DeliveryPort = {
    target: t => t === tab && open ? { conversation: 'a', cwd: '/', engine, session }
      : t === other && recovery ? { conversation: '', cwd: '/', engine, session: undefined } : undefined,
    send: () => {
      if (session !== 's') error = 'wrong session'
      sends++
      wire = true
      return true
    },
    wake() {}, steer() {}, rescue() { recovery = true; return other },
    restore: (where, items) => new Promise<boolean>(resolve => {
      if (draft || JSON.stringify(items) !== JSON.stringify([prompt])) error = 'wrong or concurrent draft'
      draft = ok => {
        draft = undefined
        if (ok) { writes++; disk.marker = where }
        resolve(ok)
      }
    }),
  }
  const start = () => {
    const instance = new NativeSubmissions({
      storageDir: () => '.', config: () => ({}), chat: (t: string) => t, entries: () => [], delivery: port,
      returned: (t: string) => t === disk.marker ? ReturnMarker.from({ kind: 'queue', ids: [id] }) : undefined,
      publish(channel: string, ...args: unknown[]) {
        if (channel === 'session:submission') reply = args[1] as typeof reply
        instance.observe({ kind: 'event', channel, args })
      },
    })
    if (open) instance.bound(tab)
    return instance
  }
  let ledger = start()
  const observe = (channel: string, ...args: unknown[]) => ledger.observe({ kind: 'event', channel, args })
  const submit = () => {
    reply = undefined
    disk.barrier = composer && !disk.unreadable
    void ledger.submitMessage(tab, 'expanded', id, { source: prompt, draft: undefined, accepted() {} })
      .catch((e: unknown) => { error = e })
  }
  const restart = (fault: boolean) => {
    // A crash discards unresolved writes. No in-process callback survives.
    clearTimeout(ledger.presentation.journal.timer)
    disk.first = undefined
    draft = transfer = undefined
    disk.barrier = false
    session = undefined
    // A receipt seen only while storage was blocked cannot survive a
    // crash. The server still owns the message and a resend is forbidden.
    if (volatileReceipt) acknowledged = false
    volatileReceipt = false
    disk.unreadable = fault
    ledger = start()
  }
  const steps: Record<string, () => void> = {
    submit, repeat: submit,
    'first ok': () => { composer = false; disk.first!(true) },
    'first EIO': () => disk.first!(false),
    send: () => {
      session = engine === 'original' ? 's' : 's2'
      observe('connection-state-changed', tab, { status: 'connected' })
    },
    'server accept': () => { accepted = true },
    receipt: () => {
      volatileReceipt = disk.unreadable && !acknowledged
      acknowledged = true
      observe('session:submission', tab, { sessionId: 's', id, state: 'read', committed: true })
    },
    'reply lost': () => {
      session = undefined
      transfer?.([])
      transfer = undefined
      observe('connection-state-changed', tab, { status: 'disconnected' })
    },
    close: () => {
      if (session) transfer = ledger.delivery.closingQueue(tab, session)
      open = false
      session = undefined
      observe('tab:closed', tab)
    },
    'second close': () => { recovery = false; observe('tab:closed', other) },
    handoff: () => { transfer!(accepted ? [] : [id]); transfer = undefined; wire = accepted },
    disconnect: () => {
      connected = recovery = open = false
      session = undefined
      ledger.forgetSessions()
    },
    reconnect: () => {
      connected = open = true
      session = undefined
      engine = 'original'
      disk.unreadable = volatileReceipt = false
      ledger.bound(tab)
      observe('session-restarted', tab, { engine })
    },
    switch: () => {
      engine = engine === 'original' ? 'other' : 'original'
      session = undefined
      ledger.bound(tab)
      observe('session-restarted', tab, { engine })
    },
    cancel: () => { void ledger.delivery.control('submission-action', [tab, id, 'cancel']) },
    'draft ok': () => draft!(true),
    'draft refused': () => draft!(false),
    restart: () => restart(false),
    'read EIO': () => restart(true),
  }
  for (const event of order) {
    steps[event]!()
    await tick()
    if (!disk.first) await ledger.presentation.journal.flush()
    if (error) throw error
    const rows = disk.file.submissions
    assert.ok(sends <= 1 && writes <= 1, 'duplicate send or draft')
    assert.ok(!sends || !composer, 'sent before durable admission')
    // An attempt after server acceptance, or an intent covered by a draft
    // marker, is evidence of the transition, not a second executable copy.
    const live = rows.filter(row => !row.receipt.committed && row.receipt.state !== 'cancelled' &&
      !(accepted && row.delivery?.attempt) && !(disk.marker && row.delivery?.returning))
    assert.equal(Number(composer) + Number(accepted) + writes + live.length, 1, 'lost or duplicated ownership')
    if (live.length) assert.deepEqual(live[0]?.source, prompt)
    if (composer) assert.equal(rows.length, 0, 'refused reservation survived')
    if (acknowledged) assert.ok(!writes)
    if (event === 'repeat' && !disk.unreadable) {
      if (writes) assert.equal(reply?.state, 'cancelled')
      if (acknowledged) assert.equal(reply?.committed, true)
    }
  }
  clearTimeout(ledger.presentation.journal.timer)
  const next: string[] = []
  if (!order.length) return { next: ['submit'], key: '' }
  if (disk.first) next.push('first ok', 'first EIO')
  if (draft) next.push('draft ok', 'draft refused')
  if (open) {
    next.push('close', 'switch')
    if (!session && !composer) next.push('send')
    if (!draft && !composer && !accepted) next.push('cancel')
    if (!disk.first && engine === 'original') next.push(composer ? 'submit' : 'repeat')
  }
  if (recovery) next.push('second close')
  if (transfer) next.push('handoff')
  if (wire && !accepted) next.push('server accept')
  if ((session || transfer) && wire && !acknowledged) next.push('reply lost')
  if (session === 's' && accepted && !acknowledged) next.push('receipt')
  if (connected) next.push('disconnect')
  if (!open || disk.unreadable || !session && wire) next.push('reconnect')
  next.push('restart', 'read EIO')
  // Canonicalize the random names, preserving equality between owners.
  const names = new Map<string, number>()
  function canonical(_key: string, value: unknown) {
    if (typeof value !== 'string' || !value.startsWith('conversation-')) return value
    if (!names.has(value)) names.set(value, names.size)
    return 'record-' + names.get(value)
  }
  const key = JSON.stringify([open, recovery, engine, session, connected, composer, wire, accepted, acknowledged, sends,
    disk.marker, disk.unreadable, volatileReceipt, !!disk.first, !!draft, !!transfer, disk.file.settled, disk.file.submissions.map(r =>
      [r.tabId, r.delivery, r.receipt.state, r.receipt.committed])], canonical)
  return { next, key }
}

test('ownership across admission, close, return, handoff and host failure', async t => {
  let disk: Disk
  const read = t.mock.method(WorkspaceSubmissionState.prototype, 'load', () => {
    if (disk.unreadable) throw new Error('EIO')
    return structuredClone(disk.file)
  })
  const save = t.mock.method(WorkspaceSubmissionState.prototype, 'save', (state: SubmissionState) => disk.write(state))
  const warn = t.mock.method(console, 'warn', () => {})
  const seen = new Set<string>()
  let layer: string[][] = [[]], count = 0
  for (let depth = 0; depth <= 9; depth++) {
    const more: string[][] = []
    for (const order of layer) {
      if (t.signal.aborted) return
      disk = new Disk()
      const state = await walk(order, disk).catch(cause => {
        throw new Error('Shortest failing order: ' + order.join(' -> ') + ': ' + String(cause), { cause })
      })
      count++
      for (const fn of [read, save, warn]) fn.mock.resetCalls()
      // Exhaust every prefix through six events. Extend each distinct
      // observable state through nine to cover late replies and restarts.
      if (depth >= 6 && seen.has(state.key)) continue
      seen.add(state.key)
      for (const event of state.next) more.push([...order, event])
    }
    layer = more
  }
  t.diagnostic(count + ' prefixes, ' + seen.size + ' states')
})
