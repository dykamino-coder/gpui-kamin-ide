import './linux-browser-only.mjs'
import { handleNotifications } from '../acceptance/browser.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'
import { firstConversation } from './fixtures/host-read.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

test('draft revisions, queue limits and workspace layout stay consistent across windows', { timeout: 45000 }, async t => {
  const proof = fixtureEvidence('draft-contract', {
    draft: { ids: ['api:invoke', 'invoke:*', 'invoke:workspace:draft:get', 'invoke:workspace:draft:update', 'event:workspace:draft:state'],
      assertion: 'The generic bridge accepts a revision, rejects stale and unknown sessions, and broadcasts text-only edits without resending the attachment list.' },
    full: { ids: ['event:workspace:draft:notice', 'forward:packages/host/main/sent-draft.ts#channel'],
      assertion: 'Returning a 33rd attachment on Escape produces a visible notice in both windows, preserving the queued item and the saved draft.' },
    dismiss: { ids: ['invoke:workspace:queue-dismiss'],
      assertion: 'An invalid batch dismisses nothing. Duplicated IDs dismiss only the requested queued item on both pages without changing the draft.' },
    shell: { ids: ['invoke:workspace:shell:get', 'invoke:workspace:shell:update', 'route:workspace:shell:update', 'event:workspace:shell:state'],
      assertion: 'Two concurrent layout updates receive distinct committed revisions. Both windows and a restarted host agree with the file after a rejected resize.' },
  })
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const open = async () => {
    const page = await browser.newPage()
    page.setDefaultTimeout(6000)
    const events = []
    page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
      const frame = JSON.parse(payload.toString())
      if (frame.kind === 'event' && ['workspace:draft:state', 'workspace:draft:notice', 'workspace:shell:state'].includes(frame.channel))
        events.push(frame)
    }))
    await handleNotifications(page)
    await fixture.openPage(page)
    const invoke = (channel, ...args) => page.evaluate(([name, args]) => window.kaminBridge.invoke(name, ...args), [channel, args])
    return { page, invoke, seen: channel => events.filter(f => f.channel === channel).map(f => f.args) }
  }
  const a = await open()
  await a.page.getByRole('button', { name: 'No folder session', exact: true }).click()
  const { id, conversationId } = await firstConversation(a.page, 6000)
  await fixture.waitForPeer(conversationId)
  const b = await open()
  const views = [a, b]
  const file = name => ({ name, path: '/workspace/' + name, ext: 'txt' })
  const attachments = Array.from({ length: 32 }, (_, i) => file(i + '.txt'))
  const draft = { text: 'Следующий текст', attachments }
  const get = 'workspace:draft:get'
  const update = 'workspace:draft:update'
  let saved
  await proof.prove('draft', async () => {
    const initial = await a.invoke(get, id)
    const first = await a.invoke(update, id, initial.revision, { text: 'First', attachments })
    assert.equal(first.accepted, true)
    assert.equal(first.state.revision, initial.revision + 1)
    assert.deepEqual(await b.invoke(update, id, initial.revision, { text: 'stale' }), { accepted: false, state: first.state })
    await assert.rejects(b.invoke(get, 'unknown-chat'), /Unknown draft session/)
    const last = await b.invoke(update, id, first.state.revision, { text: draft.text })
    assert.equal(last.accepted, true)
    assert.deepEqual(last.state, { revision: first.state.revision + 1, manifest: first.state.manifest, value: { text: draft.text } })
    saved = { ...last.state, value: draft }
    for (const view of views) {
      assert.deepEqual(await view.invoke(get, id), saved)
      assert.deepEqual(view.seen('workspace:draft:state'), [[id, first.state], [id, last.state]])
    }
  })
  const queue = page => page.locator('.widget-card').filter({ has: page.getByText('Message Queue', { exact: true }) })
  async function enqueue(key) {
    const value = { text: key, attachments: [file(key + '.txt')] }
    await a.page.evaluate(({ id, key, value }) => window.kaminBridge.submitText(id, key, key, value), { id, key, value })
    await fixture.wait(frame => frame.type === 'session:submitText' && frame.submissionId === key)
    fixture.send(conversationId, { type: 'session:submission', id: key, state: 'fallback', cancelable: false })
    for (const { page } of views) await queue(page).getByText(key, { exact: false }).first().waitFor()
  }
  await proof.prove('full', async () => {
    await enqueue('overflow')
    await a.page.evaluate(id => window.kaminBridge.escapeSession(id, ['overflow'], 'restore'), id)
    for (const view of views) {
      const warning = view.page.locator('[data-workspace-draft="notice"]')
      await warning.waitFor()
      const [[owner, text]] = view.seen('workspace:draft:notice')
      assert.equal(owner, id)
      assert.match(text, /remain in the queue/)
      assert.ok((await warning.innerText()).includes(text))
      await warning.getByRole('button', { name: 'Dismiss' }).click()
      assert.deepEqual(await view.invoke(get, id), saved)
      assert.equal(await queue(view.page).count(), 1)
    }
  })
  await proof.prove('dismiss', async () => {
    const dismiss = 'workspace:queue-dismiss'
    await enqueue('survivor')
    await assert.rejects(b.invoke(dismiss, id, ['overflow', null]), /Expected queue item IDs/)
    for (const { page } of views) assert.ok((await queue(page).innerText()).includes('overflow'))
    await a.invoke(dismiss, id, ['overflow', 'overflow'])
    for (const view of views) {
      await queue(view.page).getByText('overflow', { exact: false }).waitFor({ state: 'detached' })
      assert.ok((await queue(view.page).innerText()).includes('survivor'))
      assert.deepEqual(await view.invoke(get, id), saved)
    }
  })
  await proof.prove('shell', async () => {
    const read = 'workspace:shell:get'
    const write = 'workspace:shell:update'
    const start = await a.invoke(read)
    const replies = await Promise.all([a.invoke(write, { type: 'resize', sidebarWidth: 331 }),
      b.invoke(write, { type: 'resize', rightWidth: 371 })])
    assert.equal(replies[0].sidebarWidth, 331)
    assert.equal(replies[1].rightWidth, 371)
    replies.sort((a, b) => a.revision - b.revision)
    assert.deepEqual(replies.map(s => s.revision), [start.revision + 1, start.revision + 2])
    const latest = replies[1]
    assert.equal(latest.sidebarWidth, 331)
    assert.equal(latest.rightWidth, 371)
    await assert.rejects(a.invoke(write, { type: 'resize', sidebarWidth: 1 }), /layout could not be saved/)
    for (const view of views) {
      assert.deepEqual(await view.invoke(read), latest)
      assert.deepEqual(view.seen('workspace:shell:state').filter(([s]) => s.revision > start.revision), replies.map(s => [s]))
      await view.page.close()
    }
    assert.deepEqual(JSON.parse(await readFile(fixture.root + '/storage/workspace-shell.json', 'utf8')), latest)
    await fixture.restart()
    const fresh = await open()
    assert.deepEqual(await fresh.invoke(read), latest)
    assert.deepEqual((await fresh.invoke(get, id)).value, draft)
  })
  await writeFixture(t, browser, 'draft-contract', { kind: 'partial-draft-contract', checks: proof.finish() })
})
