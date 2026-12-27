import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SubmissionOutbox } from '../../packages/browser-client/src/submission-outbox.js'
import { conversationId, fixture, original, tab } from './fixtures/delivery.js'

const tick = () => new Promise<void>(resolve => setImmediate(resolve))

// The page can observe a new engine before either the old submission's
// receipt or the reply to its admission check. The tab id need not change.
test('a switch returns each message to at most one place, with the original history', async t => {
  let count = 0
  for (const identity of ['same', 'continued', 'reopened', 'replaced']) {
    for (const owner of ['offline', 'lost frame', 'admitted', 'already returned']) {
      for (const lost of [false, true]) {
        const steps = [identity, owner, lost ? 'lost probe' : 'probe']
        const old = { id: tab, conversationId, cwd: '/project', engine: 'codex' }
        const next = {
          ...old, engine: 'claude', ...(identity === 'reopened' && { id: 'fresh' }),
          ...(['continued', 'replaced'].includes(identity) && { conversationId: 'next' }),
          ...(identity === 'continued' && { continuedFrom: [conversationId] }),
        }
        const data = new Map<string, string>()
        const disk = {
          get length() { return data.size },
          key: (i: number) => [...data.keys()][i] ?? null,
          getItem: (key: string) => data.get(key) ?? null,
          setItem: (key: string, value: string) => { data.set(key, value) },
          removeItem: (key: string) => { data.delete(key) },
        }
        const gotIt = owner === 'admitted' || owner === 'already returned'
        const locations = gotIt ? ['host'] : [] as string[]
        let posts = 0, probes = 0
        const page = () => new SubmissionOutbox({
          submissionStorage: () => disk,
          async admission() {
            if (++probes === 1 && lost) throw new Error('probe lost')
            return gotIt
          },
          async returnSubmission(args, orphan) {
            assert.deepEqual(args[3], original)
            locations.push(orphan ? 'separate' : args[0])
          },
        }, 'ws://fixture/bridge', {
          submit() { posts++ }, action() {}, cancel() {}, buffered: () => 0, restart() {},
        })
        const connect = (box: SubmissionOutbox, route: typeof old) => {
          box.open('account', () => {})
          box.heard('tab:list-changed', [[route]])
          box.heard('workspace:snapshot-end')
        }
        const a = page()
        connect(a, old)
        if (owner === 'offline') a.stop()
        a.remember('pty-submit-text', [tab, 'expanded', 'one', original])
        if (owner === 'offline') connect(a, next)
        else a.heard('tab:list-changed', [[next]])
        await tick()
        a.stop()
        const b = page()
        connect(b, next)
        await tick()
        b.stop()
        const expected = gotIt ? 'host' : identity === 'replaced' ? 'separate' : next.id
        assert.deepEqual({ locations, pending: data.size, posts },
          { locations: [expected], pending: 0, posts: owner === 'offline' ? 0 : 1 }, steps.join(' -> '))
        count++
      }
    }
  }
  t.diagnostic(count + ' switch sequences')
})

test('the host returns a stale page send to the continued chat and leaves the visible tab alone', async t => {
  const f = await fixture(t)
  const a = await f.start()
  await a.connect()
  const change = (engine: string, revision: number, id: string, continues?: string) => {
    const sessionId = 'session-' + revision
    a.peer.send(JSON.stringify({ type: 'session:restarted', historyKept: true, sessionId,
      engine, conversationId: id, revision, continues }))
    return a.wait(frame => frame.channel === 'session-restarted' && frame.args[1].sessionId === sessionId, engine)
  }
  await change('codex', 1, conversationId)
  const before = (await a.invoke('tab:list')).find((r: any) => r.id === tab)
  assert.equal(before.engine, 'codex')
  const next = conversationId.replace(/2$/, '3')
  await change('claude', 2, next, conversationId)
  const visible = await a.invoke('tab:get-active')
  const address = { conversationId, cwd: f.root, engine: before.engine }
  a.send('pty-submit-text', tab, 'expanded', 'one', original, address)
  assert.deepEqual(await a.invoke('submission:draft', tab, 'one', 'admission', address), { admitted: true })
  assert.deepEqual((await a.invoke('workspace:draft:get', tab)).value, original)
  assert.deepEqual((await a.invoke('tab:list')).map((r: any) => r.id), [tab])
  const rescue = await a.invoke('tab:create', { cwd: f.root, backgroundDraft: true })
  assert.ok(rescue && rescue !== tab)
  assert.deepEqual(await a.invoke('tab:get-active'), visible)
  assert.deepEqual(f.sent(), [])
})
