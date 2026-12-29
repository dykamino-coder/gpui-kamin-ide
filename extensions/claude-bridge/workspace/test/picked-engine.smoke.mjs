// A chat restored on one engine: the person picks another one and sends at once.
// The page holds the message until the chat is drawn, and it goes to the picked
// engine, once. Built page, real host; the server behind it is synthetic.
import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { waitForHost } from './fixtures/host-read.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

const engines = [
  { id: 'claude', name: 'Claude', icon: 'fa-gem' },
  { id: 'codex', name: 'ChatGPT', icon: 'fa-robot' },
]
const entry = (model, displayName) => ({ id: model, model, displayName, isDefault: true, reasoningEfforts: [] })
const TEXT = 'which berth did I tell you'

for (const refused of [false, true])
  test(`a message sent right after the pick of another engine${refused ? ' that is refused' : ''}`, { timeout: 90000 }, async t => {
    let opening = {}
    const fixture = await previewFixture(t, { conversations: true, opening: () => opening })
    const browser = await chromium.launch({ headless: true })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    page.setDefaultTimeout(15000)
    await fixture.openPage(page)
    await page.getByRole('button', { name: 'No folder session', exact: true }).click()
    await fixture.wait(f => f.type === 'session:create')
    const id = (await waitForHost(page, 15000, async () => { const [tab] = await window.kaminBridge.listTabs(); return tab?.conversationId && tab })).conversationId
    const send = frame => fixture.send(id, { sessionId: id, ...frame })
    const describe = () => {
      send({ type: 'agent:preferences', engines, defaultEngine: 'codex' })
      send({ type: 'engine:models', engine: 'claude', models: [entry('claude-haiku-5-5', 'Haiku 5.5')] })
      send({ type: 'engine:models', engine: 'codex', models: [entry('gpt-6.3-astra', 'GPT-6.3-Astra')] })
    }
    describe()
    send({ type: 'session:started', engine: 'codex', model: 'gpt-6.3-astra' })
    await waitForHost(page, 15000, async () => (await window.kaminBridge.listTabs())[0].engine === 'codex')

    opening = { delay: 1500, engine: 'codex', model: 'gpt-6.3-astra', cliPending: true }
    await fixture.restart()
    await fixture.openPage(page)
    const trigger = page.locator('#input-controls .perm-trigger').last()
    await trigger.click()
    const row = page.locator('[data-menu-row="claude"]')
    await row.hover()
    if (await row.getAttribute('aria-expanded') !== 'true') await row.press('ArrowRight')
    await page.getByRole('menuitemradio').filter({ hasText: 'Haiku' }).first().click()
    await page.locator('#prompt-input').fill(TEXT)
    await page.locator('#prompt-input').press('Enter')
    await fixture.wait(f => f.type === 'session:resume')
    await fixture.waitForPeer(id)
    // The history is still on its way when the server answers the pick.
    const history = { type: 'jsonl:status', status: 'watching', replayComplete: false }
    send({ ...history, replayProgress: { sent: 1, total: 100 } })
    await fixture.wait(f => f.type === 'session:switch-engine')
    await page.locator('.held-send').waitFor()
    await page.waitForTimeout(400)
    // The page lets the message go while the host already has the answer.
    send({ ...history, replayComplete: true })
    if (refused) send({ type: 'session:engine-switch-failed', error: 'Claude is not available.' })
    else send({ type: 'session:restarted', sessionId: 'moved', engine: 'claude', model: 'claude-haiku-5-5', historyKept: true })
    const sent = () => fixture.receivedFrames().filter(f => f.type === 'session:submitText').map(f => f.data)
    const input = page.locator('#prompt-input')
    if (!refused) await fixture.wait(f => f.type === 'session:submitText')
    await page.waitForTimeout(2500)
    assert.equal(sent().length, refused ? 0 : 1)
    assert.equal(await input.inputValue(), refused ? TEXT : '')
    const shown = await page.locator('body').innerText()
    assert.doesNotMatch(shown, /for another engine|Draft changed/)
    assert.equal(shown.split('Claude is not available.').length - 1, refused ? 1 : 0)
  })
