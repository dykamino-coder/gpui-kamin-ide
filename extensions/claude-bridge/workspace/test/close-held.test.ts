import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { conversationId, fixture, original, tab } from './fixtures/delivery.js'

const second = { text: 'next message', attachments: [{ path: '/fixture/b.txt', name: 'b.txt', ext: 'txt' }] }
const both = { text: original.text + '\n' + second.text, attachments: [...original.attachments, ...second.attachments] }

async function closeHeld(t: TestContext) {
  const f = await fixture(t)
  const first = await f.start()
  await first.connect([], 'generation', true)
  first.message('one')
  await f.wire('one')
  first.reply({ id: 'one', state: 'sending', warning: 'Waiting for the terminal composer' })
  await first.receipt('one', 'sending')
  first.send('pty-submit-text', tab, 'wire next', 'two', second)
  await f.wire('two')
  first.reply({ id: 'two', state: 'queued' })
  first.send('tab:close', tab)
  const end = await f.end()
  await first.wait(frame => frame.channel === 'tab:closed' && frame.args[0] === tab, 'tab closed')
  assert.equal(end.handoff, true, 'a close must ask which messages never reached the CLI')
  const reopen = () => first.invoke('session:resume', { conversationId, cwd: f.root })
  const reply = (transferable: string[]) => {
    // SessionEnd completes and publishes closed before the handoff promise runs.
    const send = (frame: object) => end.peer.send(JSON.stringify(frame))
    send({ type: 'session:closed', sessionId: 'session', outcome: 'success' })
    send({ type: 'session:handoff', sessionId: 'foreign', transferable: ['one', 'two'] })
    send({ type: 'session:handoff', sessionId: 'session', transferable })
  }
  return { f, first, reopen, reply, end }
}

async function until(test: () => boolean | Promise<boolean>) {
  const signal = AbortSignal.timeout(10_000)
  while (!await test()) await delay(20, undefined, { signal })
}

test('close while two submissions wait in the terminal, reopen before the handoff', async t => {
  const { f, first, reopen, reply } = await closeHeld(t)
  const where = await reopen()
  const draft = async () => (await first.invoke('workspace:draft:get', where)).value
  assert.equal((await draft()).text, '')
  reply(['two', 'one'])
  await until(async () => !!(await draft()).text)
  assert.deepEqual(await draft(), both)
  const check = (id: string) => first.invoke('submission:draft', tab, id, 'admission',
    { conversationId, engine: 'claude', cwd: f.root })
  assert.deepEqual(await check('one'), { admitted: true })
  assert.deepEqual(await check('never-seen'), { admitted: false })
  assert.deepEqual(f.sent(), ['one', 'two'])
})

test('the closing page can disappear before handoff and the host can restart before reopening', async t => {
  const { f, first, reply } = await closeHeld(t)
  const gone = once(first.page, 'close')
  first.page.close()
  await gone
  reply(['two', 'one'])
  await until(() => f.ledger().filter((item: any) => item.delivery?.returning).length === 2)
  await first.kill()
  await f.remove() // The same conversation reopens under a different tab id.
  const fresh = await f.start()
  const draft = async () => (await fresh.invoke('workspace:draft:get', 'other')).value
  await until(async () => !!(await draft()).text)
  assert.deepEqual(await draft(), both)
  assert.deepEqual(f.sent(), ['one', 'two'])
})

for (const lost of [false, true]) test('unproven ids retain their full input, lost socket = ' + lost, async t => {
  const { f, first, reopen, reply, end } = await closeHeld(t)
  if (lost) end.peer.terminate()
  else reply(['two'])
  const where = await reopen()
  const draft = async () => (await first.invoke('workspace:draft:get', where)).value
  if (!lost) await until(async () => !!(await draft()).text)
  assert.deepEqual(await draft(), lost ? { text: '', attachments: [] } : second)
  assert.deepEqual(await first.invoke('submission:draft', where, 'one'), original)
  if (lost) assert.deepEqual(await first.invoke('submission:draft', where, 'two'), second)
  await until(() => f.ledger().some((item: any) => item.receipt.id === 'one' && item.receipt.state === 'uncertain'))
  assert.deepEqual(f.sent(), ['one', 'two'])
})
