import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { firstConversation } from './fixtures/host-read.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'
import { heldFrames, noticeShots, waitReturned } from './fixtures/refused-send.mjs'

test('an idle Codex send precedes a fast answer before and after the receipt', { timeout: 45000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  const frames = await heldFrames(page)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  const tab = await firstConversation(page, 8000)
  const send = frame => fixture.send(tab.conversationId, frame)
  send({ type: 'session:started', sessionId: tab.conversationId, engine: 'codex', model: 'gpt-6.3-astra' })
  send({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  const activity = { type: 'session:activity', sessionId: tab.conversationId, hookDriven: true }
  send({ ...activity, isWorking: true, promptReady: false })
  await page.waitForFunction(() => window.bridgeCmd.state().working && !window.bridgeCmd.state().promptReady)
  send({ ...activity, isWorking: false, promptReady: true })
  await page.waitForFunction(() => !window.bridgeCmd.state().working && window.bridgeCmd.state().promptReady)
  const input = page.locator('#prompt-input')
  // A hook can reject a submission before the CLI ever changes its activity.
  // No further readiness event is guaranteed. The next send must still work.
  // The second time the page is busy: the refusal waits behind the answers to
  // its own saves, so its clear of the input is still on the way.
  for (const [text, busy] of [['refuse-this', false], ['refuse-busy', true]]) {
    if (busy) frames.hold()
    await input.fill(text)
    await input.press('Enter')
    const refused = await fixture.wait(frame => frame.type === 'session:submitText' && frame.data === text)
    send({ type: 'session:submission', id: refused.submissionId, state: 'cancelled',
      rejected: true, text, warning: 'Hook refused', restore: { text, attachments: [] } })
    if (busy) await frames.releaseAfter('"returned"')
    await waitReturned(page, text)
  }
  const back = page.getByRole('alert').filter({ hasText: 'Hook refused' })
  await back.filter({ hasText: 'Your message is back in the input.' }).waitFor()
  assert.equal(await page.getByText('Message delivery: Hook refused').count(), 0)
  await noticeShots(page, 'back')
  // Another page writes the draft: the reason does not hide the choice.
  const { revision } = await page.evaluate(id => window.kaminBridge.invoke('workspace:draft:get', id), tab.id)
  frames.hold()
  await page.evaluate(([id, base]) => {
    void window.kaminBridge.invoke('workspace:draft:update', id, base, { text: 'other page', attachments: [] })
  }, [tab.id, revision])
  await input.fill('typed here')
  await frames.releaseAfter('other page')
  await back.filter({ hasText: 'Draft changed in another page.' }).waitFor()
  await noticeShots(page, 'conflict')
  await back.getByRole('button', { name: 'Keep this draft', exact: true }).click()
  await back.waitFor({ state: 'detached' })
  assert.equal(await input.inputValue(), 'typed here')
  // Typed on before the refusal came: one notice says why and puts it back.
  frames.hold()
  await input.fill('refuse-later')
  await input.press('Enter')
  await input.fill('typed after')
  const late = await fixture.wait(frame => frame.type === 'session:submitText' && frame.data === 'refuse-later')
  send({ type: 'session:submission', id: late.submissionId, state: 'cancelled',
    rejected: true, text: late.data, warning: 'Hook refused', restore: { text: late.data, attachments: [] } })
  await frames.releaseAfter('"returned"')
  const offer = page.getByRole('alert').filter({ hasText: 'Hook refused' })
  await offer.filter({ hasText: 'refuse-later' }).waitFor()
  assert.doesNotMatch(await offer.innerText(), /back in the input/)
  await noticeShots(page, 'offer')
  assert.equal(await input.inputValue(), 'typed after')
  await offer.getByRole('button', { name: 'Put it back in front', exact: true }).click()
  await waitReturned(page, 'refuse-later\ntyped after')
  await offer.waitFor({ state: 'detached' })
  await input.fill('hello-early')
  await input.press('Enter')
  const submitted = await fixture.wait(frame => frame.type === 'session:submitText' && frame.data === 'hello-early')
  const user = page.locator('.jsonl-entry-user').filter({ hasText: 'hello-early' })
  await user.waitFor()
  send({ type: 'jsonl:entries', entries: [
    { type: 'assistant', uuid: 'answer', engine: 'codex', _ord: 2,
      message: { role: 'assistant', content: [{ type: 'text', text: 'fast-reply' }] } },
  ] })
  const reply = page.locator('.jsonl-entry-assistant').filter({ hasText: 'fast-reply' })
  await reply.waitFor()
  async function verify() {
    assert.equal(await user.count(), 1)
    assert.ok((await user.boundingBox()).y < (await reply.boundingBox()).y)
  }
  await verify()
  send({ type: 'session:submission', id: submitted.submissionId, state: 'read', uuid: 'question' })
  send({ type: 'jsonl:entries', entries: [
    { type: 'user', uuid: 'question', _ord: 1, engine: 'codex', message: { role: 'user', content: submitted.data } },
  ] })
  await page.waitForFunction(id => window.__jsonlEntries[id]?.some(e => e.uuid === 'question'), tab.id)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await verify()

  // A stale refusal must not restore already delivered text into a newer draft.
  await input.fill('unsent next prompt')
  const draft = () => page.evaluate(async id =>
    (await window.kaminBridge.invoke('workspace:draft:get', id))?.value?.text, tab.id)
  // waitForFunction takes the promise of an async condition for a pass, so poll here.
  for (const end = Date.now() + 8000; await draft() !== 'unsent next prompt';) {
    assert.ok(Date.now() < end, 'the draft typed after a send was not saved')
    await page.waitForTimeout(50)
  }
  send({ type: 'session:submission', id: submitted.submissionId, state: 'cancelled',
    rejected: true, text: submitted.data, restore: { text: submitted.data, attachments: [] } })
  send({ ...activity, isWorking: true, promptReady: false })
  await page.waitForFunction(() => window.bridgeCmd.state().working)
  assert.equal(await draft(), 'unsent next prompt')
  assert.equal(await input.inputValue(), 'unsent next prompt')
  await verify()
  send({ ...activity, isWorking: false, promptReady: true })
  await page.reload()
  await page.waitForFunction(() => document.querySelector('#prompt-input')?.value === 'unsent next prompt')
  await reply.waitFor()
  await verify()
})
