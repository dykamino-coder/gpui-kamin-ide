import assert from 'node:assert/strict'
import { test } from 'node:test'
import { connectWorkspaceDrafts } from '@kamin/bridge-client/composer'
import { createBridgeClient } from '../src/index'
import { event, fakeHost, options } from './fake-host'

const tick = () => new Promise<void>(resolve => setImmediate(resolve))
const state = (revision: number, text: string) => ({ revision, value: { text, attachments: [] } })

test('the published composer follows the workspace connection without resending an uncertain write', async () => {
  const host = fakeHost()
  const workspace = createBridgeClient(options(host))
  const open = workspace.connect()
  const first = host.sockets[0]
  first.open()
  await open
  const drafts = connectWorkspaceDrafts(workspace)
  const seen: string[] = []
  const stop = drafts.client.watch('a', draft => seen.push(draft.text))
  function reply(socket: typeof first, channel: string, result: unknown) {
    const request = socket.sent.filter(frame => frame.kind === 'invoke').at(-1)
    assert.equal(request.channel, channel)
    socket.push({ kind: 'invoke-reply', id: request.id, generation: request.generation, ok: true, result })
  }
  try {
    reply(first, 'workspace:draft:get', state(1, 'initial'))
    await tick()
    drafts.client.save('a', state(0, 'edited').value)
    const update = first.sent.filter(frame => frame.kind === 'invoke').at(-1)
    assert.equal(update.channel, 'workspace:draft:update')
    assert.deepEqual(update.args, ['a', 1, { text: 'edited' }])
    workspace.disconnect()
    await tick()
    assert.equal(drafts.client.status('a'), 'unsaved')
    const again = workspace.connect()
    const second = host.sockets[1]
    second.open()
    await again
    reply(second, 'workspace:draft:get', state(2, 'edited'))
    await tick()
    assert.equal(drafts.client.status('a'), 'saved')
    assert.equal(second.sent.some(frame => frame.channel === 'workspace:draft:update'), false)
    second.push(event('workspace:draft:state', 'a', state(3, 'another page')))
    assert.deepEqual(seen, ['initial', 'edited', 'another page'])
    const whole = drafts.whole('a', { id: 'q', truncated: true, text: 'pre' })
    reply(second, 'submission:draft', state(0, 'preview in full').value)
    assert.equal((await whole)?.text, 'preview in full')
    stop()
    drafts.dispose()
    second.push(event('workspace:draft:state', 'a', state(4, 'late')))
    assert.equal(seen.length, 3)
  } finally {
    drafts.dispose()
    workspace.disconnect()
  }
})

test('a browser chat can act on receipts and recover drafts across reconnect without replaying writes', async () => {
  const host = fakeHost()
  const client = createBridgeClient(options(host))
  const seen: unknown[] = []
  const stop = client.onSubmission((tab, receipt) => seen.push([tab, receipt]))
  const open = client.connect()
  const first = host.sockets[0]
  first.open()
  await open
  const draft = { text: 'question', attachments: [{ path: '/sample/one', name: 'one', ext: '' }] }
  const receipt = { id: 'q', state: 'queued', actions: ['close-dialog', 'cancel'], dialogEpoch: 'epoch' }
  try {
    first.push(event('session:submission', 'tab', receipt))
    assert.deepEqual(seen, [['tab', receipt]])
    client.submissionAction('tab', 'q', 'close-dialog', 'epoch')
    client.submissionAction('tab', 'q', 'cancel')
    client.escapeSession('tab', ['queued'], 'restore')
    assert.deepEqual(first.sent.filter(row => row.kind === 'send').map(row => [row.channel, row.args]), [
      ['submission-action', ['tab', 'q', 'close-dialog', 'epoch']],
      ['submission-action', ['tab', 'q', 'cancel']],
      ['session:escape', ['tab', ['queued'], 'restore']],
    ])
    async function check(call: Promise<unknown>, channel: string, args: unknown[], result: unknown) {
      const request = first.sent.filter(frame => frame.kind === 'invoke').at(-1)
      assert.deepEqual([request.channel, request.args], [channel, args])
      first.push({ kind: 'invoke-reply', id: request.id, generation: request.generation, ok: true, result })
      assert.deepEqual(await call, result)
    }
    await check(client.submissionDraft('tab', 'q'), 'submission:draft', ['tab', 'q'], draft)
    await check(client.claimRefusalRestores('tab', ['q']), 'submission:claim-restores', ['tab', ['q']], [{ id: 'q', draft, unrestored: [] }])
    await check(client.resolveKeptRefusal('tab', 'q', 'restore'), 'submission:resolve-kept', ['tab', 'q', 'restore'], 'done')
    await check(client.getWorkspaceDraft('tab'), 'workspace:draft:get', ['tab'], { revision: 2, value: draft })
    const save = client.updateWorkspaceDraft('tab', 2, draft)
    const remove = client.dismissQueued('tab', ['q'])
    assert.deepEqual(first.sent.filter(row => row.kind === 'invoke').slice(-2).map(row => [row.channel, row.args]), [
      ['workspace:draft:update', ['tab', 2, draft]],
      ['workspace:queue-dismiss', ['tab', ['q']]],
    ])
    client.disconnect()
    await Promise.all([save, remove].map(p => assert.rejects(p, /disconnect/i)))
    assert.throws(() => client.submissionAction('tab', 'q', 'push'), /disconnect/i)
    const reopen = client.connect()
    const second = host.sockets[1]
    second.open()
    await reopen
    assert.equal(second.sent.length, 0)
    const refused = { id: 'q', state: 'cancelled', rejected: true, restore: draft }
    second.push(event('session:submission', 'another-tab', refused))
    stop()
    second.push(event('session:submission', 'ignored', receipt))
    assert.deepEqual(seen, [['tab', receipt], ['another-tab', refused]])
  } finally {
    stop()
    client.disconnect()
  }
})
