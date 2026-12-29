import './linux-browser-only.mjs'
import { firstConversation } from './fixtures/host-read.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { framesOf } from './fixtures/socket-frames.mjs'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'

test('crashed host restores uncertain and committed receipts to fresh pages without repeating submissions', { timeout: 60000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  let context = await browser.newContext()
  async function open() {
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    const receipts = []
    page.on('websocket', socket => socket.on('framereceived', event => {
      for (const frame of framesOf(event.payload)) if (frame.channel === 'session:submission') receipts.push(frame.args[1])
    }))
    await fixture.openPage(page)
    return { page, receipts }
  }
  let { page } = await open()
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  let tab
  const deadline = Date.now() + 15000
  while (!(tab = (await page.evaluate(() => window.kaminBridge.listTabs()))[0])?.conversationId) {
    assert.ok(Date.now() < deadline, 'Conversation identity timed out')
    await sleep(50)
  }
  const pending = 'PENDING_RESTART_SENTINEL', committed = 'COMMITTED_RESTART_SENTINEL'
  await page.evaluate(({ id, pending, committed }) => {
    window.kaminBridge.submitText(id, pending, 'pending-restart')
    window.kaminBridge.submitText(id, committed, 'committed-restart')
  }, { id: tab.id, pending, committed })
  await fixture.wait(frame => frame.type === 'session:submitText' && frame.submissionId === 'committed-restart')
  await context.close() // Receipt transitions persist while no browser exists.
  fixture.send(tab.conversationId, { type: 'session:submission', id: 'committed-restart', state: 'read', uuid: 'committed-uuid' })
  fixture.send(tab.conversationId, { type: 'jsonl:entries', entries: [
    { type: 'user', uuid: 'committed-uuid', _ord: 1, message: { role: 'user', content: committed } },
  ] })
  await fixture.tool('Write', { file_path: `${fixture.root}/restart-barrier.txt`, content: 'shared handler barrier' })
  // JSONL delivery to presentation is batched independently of tool responses.
  // Crash only after observing the durable commitment, with zero browser pages.
  const persistedDeadline = Date.now() + 15000
  for (;;) {
    const journal = JSON.parse(await fs.readFile(`${fixture.root}/storage/workspace-submissions-v2.json`, 'utf8'))
    if (journal.submissions.some(item => item.receipt.id === 'committed-restart' && item.receipt.committed)) break
    assert.ok(Date.now() < persistedDeadline, 'Zero-page UUID commitment was not persisted')
    await sleep(50)
  }
  await fixture.restart(true) // SIGKILL our isolated host, never the bridge server.
  context = await browser.newContext()
  t.after(() => context.close())
  for (let n = 0; n < 2; n++) {
    const fresh = await open()
    page = fresh.page
    await page.getByText('Unconfirmed', { exact: true }).first().waitFor()
    const pendingReceipt = fresh.receipts.find(receipt => receipt.id === 'pending-restart')
    const committedReceipt = fresh.receipts.find(receipt => receipt.id === 'committed-restart')
    assert.equal(pendingReceipt?.state, 'uncertain')
    assert.equal(pendingReceipt?.cancelable, false)
    assert.match(pendingReceipt?.warning ?? '', /restarted/)
    assert.equal(committedReceipt?.committed, true)
    assert.equal(await page.locator('.jsonl-entry-user').filter({ hasText: pending }).count(), 1)
    const storedRows = await page.evaluate(id => (window.__jsonlEntries?.[id] ?? []).filter(row => row.uuid === 'committed-uuid').length, tab.id)
    assert.equal(await page.locator('.jsonl-entry-user').filter({ hasText: committed }).count(), storedRows,
      'A committed receipt must not become a new optimistic row after process restart')
    await page.evaluate(({ id, pending }) => window.kaminBridge.submitText(id, pending, 'pending-restart'), { id: tab.id, pending })
  }
  await page.evaluate(id => window.kaminBridge.submitText(id, 'new post-restart submission', 'new-restart'), tab.id)
  await fixture.wait(frame => frame.type === 'session:submitText' && frame.submissionId === 'new-restart')
  assert.equal(fixture.receivedFrames().filter(frame => frame.type === 'session:submitText' && frame.submissionId === 'pending-restart').length, 1)
  assert.equal(fixture.receivedFrames().filter(frame => frame.type === 'session:submitText' && frame.submissionId === 'committed-restart').length, 1)
})

for (const blockJournal of [false, true]) test('a refused draft survives host death and resolves with ' +
    (blockJournal ? 'the second journal write blocked' : 'both writes complete'), { timeout: 45000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  async function open() {
    const page = await browser.newPage()
    page.setDefaultTimeout(8000)
    await fixture.openPage(page)
    return page
  }
  const page = await open()
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  const tab = await firstConversation(page, 8000)
  const file = name => ({ name, path: '/workspace/' + name, ext: 'txt' })
  const original = { text: 'Верни текст', attachments: [file('first.txt')] }
  const busy = { text: 'next', attachments: Array.from({ length: 32 }, (_, i) => file(i + '.txt')) }
  const save = (view, draft) => view.evaluate(async ({ id, draft }) => {
    const { revision } = await window.kaminBridge.invoke('workspace:draft:get', id)
    return (await window.kaminBridge.invoke('workspace:draft:update', id, revision, draft)).accepted
  }, { id: tab.id, draft })
  const read = view => view.evaluate(async id => (await window.kaminBridge.invoke('workspace:draft:get', id)).value, tab.id)
  assert.equal(await save(page, busy), true)
  const messages = [original, { text: 'И второй', attachments: [file('second.txt')] }]
  const button = view => view.getByRole('button', { name: 'Put it back in front', exact: true })
  for (const [index, source] of messages.entries()) {
    const key = 'held-restart-' + index
    await page.evaluate(({ id, source, key }) => window.kaminBridge.submitText(id,
      'wire text with file path ' + key, key, source), { id: tab.id, source, key })
    await fixture.wait(frame => frame.type === 'session:submitText' && frame.submissionId === key)
    fixture.send(tab.conversationId, { type: 'session:submission', id: key, state: 'cancelled', rejected: true })
    await button(page).nth(index).waitFor()
  }
  await page.close()
  await fixture.restart(true)
  const fresh = await open()
  await button(fresh).nth(1).waitFor()
  assert.deepEqual(await read(fresh), busy)
  assert.equal(await save(fresh, { text: busy.text, attachments: [] }), true)
  // The isolated host rejects the ledger rename regardless of temp name.
  // Its old receipt must still be pending on disk.
  const journal = fixture.root + '/storage/workspace-submissions-v2.json'
  if (blockJournal) await fs.mkdir(journal + '.block-rename')
  await button(fresh).first().click()
  await button(fresh).nth(1).waitFor({ state: 'hidden' })
  await button(fresh).click()
  await button(fresh).waitFor({ state: 'hidden' })
  const expected = { text: messages.map(m => m.text).join('\n') + '\nnext', attachments: messages.flatMap(m => m.attachments) }
  assert.deepEqual(await read(fresh), expected)
  // Draft recovery is durable before receipt cleanup starts. Observe
  // the actual cleanup attempt before checking the surviving journal.
  const deadline = AbortSignal.timeout(5000)
  for (;;) {
    if (blockJournal ? await fs.stat(journal + '.refused').then(() => true, () => false)
      : JSON.parse(await fs.readFile(journal, 'utf8')).submissions.every(item => !item.receipt.kept)) break
    await new Promise(resolve => setTimeout(resolve, 10))
    deadline.throwIfAborted()
  }
  const durable = JSON.parse(await fs.readFile(journal, 'utf8'))
  assert.equal(durable.submissions.length, 2)
  for (const saved of durable.submissions) assert.equal(!!saved.receipt.kept, blockJournal)
  await fresh.close()
  await fixture.restart(true)
  if (blockJournal) await fs.rmdir(journal + '.block-rename')
  const final = await open()
  assert.deepEqual(await read(final), expected)
  assert.equal(await button(final).count(), 0)
  for (const key of ['held-restart-0', 'held-restart-1']) {
    assert.equal(await final.evaluate(({ id, key }) => window.kaminBridge.resolveKeptRefusal(id, key, 'restore'),
      { id: tab.id, key }), 'missing')
    assert.equal(fixture.receivedFrames().filter(f => f.type === 'session:submitText' && f.submissionId === key).length, 1)
  }
})
