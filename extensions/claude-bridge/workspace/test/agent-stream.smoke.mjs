import './linux-browser-only.mjs'
import { firstConversation, waitForHost } from './fixtures/host-read.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'

// A fake child stream through the production page: the server's child index
// arrives again and again while the user switches tabs, a second browser client
// attaches late and the first one loses its socket. Every client shows each
// child once, nested children stay under their parent, and once every child has
// ended nothing is left running.
test('a child-agent stream survives tab switches, a late client and a link cut', { timeout: 45000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const open = async () => {
    const page = await browser.newPage()
    page.setDefaultTimeout(6000)
    await fixture.openPage(page)
    return page
  }
  const a = await open()
  await a.getByRole('button', { name: 'No folder session', exact: true }).click()
  const tab = await firstConversation(a, 6000)
  await fixture.waitForPeer(tab.conversationId)
  const send = frame => fixture.send(tab.conversationId, frame)
  const timestamp = new Date().toISOString()
  const type = 'general-purpose'
  const spawn = (id, description) => ({ type: 'tool_use', name: 'Agent', id, input: { subagent_type: type, description } })
  // Alpha's own transcript spawns Gamma: the index carries that row with Alpha. As the server's live
  // index announcement (jsonl-watcher): a watching status with the index and no replay marker.
  const index = states => ({ type: 'jsonl:status', status: 'watching', filePath: '/fixture/main.jsonl', segmentIndex: {
    boundaries: [], counts: [1], childAgents: [
      { id: 'a1', parent: null, call: 'toolu_Alpha', type, model: 'claude-haiku-5-5', state: states.alpha, startedAt: timestamp,
        rows: [{ type: 'assistant', isSidechain: true, agentId: 'a1', message: { content: [spawn('toolu_Gamma', 'Gamma')] } }] },
      { id: 'a2', parent: null, call: 'toolu_Beta', type, state: states.beta, startedAt: timestamp },
      { id: 'a3', parent: 'a1', call: 'toolu_Gamma', type, state: states.gamma, startedAt: timestamp },
    ] } })
  const working = isWorking => send({ type: 'session:activity', sessionId: tab.conversationId, hookDriven: true,
    isWorking, promptReady: !isWorking })

  const panel = page => page.getByRole('region', { name: 'AGENTS', exact: true })
  // The panel layout is the workspace's: a late client may already show it.
  // Narrow, as agents.smoke.mjs opens it: the panel then has the page's width.
  async function showAgents(page) {
    await page.setViewportSize({ width: 320, height: 860 })
    const show = page.getByRole('button', { name: 'Show Agents', exact: true })
    await Promise.race([show.waitFor(), panel(page).waitFor()]).catch(() => {})
    await sleep(300)
    if (await show.isVisible()) await show.click()
    await panel(page).waitFor()
  }
  // The side a row is on and how many rows carry its name: one each, never two.
  async function sides(page) {
    const out = {}
    if (!(await panel(page).getByRole('tablist').count())) return out // no agents in this chat
    // Every tab the panel shows, by its label without counts.
    const labels = (await panel(page).getByRole('tab').allInnerTexts()).map(label => label.replace(/[\d\s·]+/g, ' ').trim())
    for (const side of labels) {
      await panel(page).getByRole('tab').filter({ hasText: side }).first().click()
      for (const name of ['Alpha', 'Beta', 'Gamma']) {
        const rows = await panel(page).getByRole('button').filter({ hasText: name }).count()
        if (rows) out[name] = (out[name] ? out[name] + '+' : '') + side + (rows > 1 ? ` x${rows}` : '')
      }
    }
    return out
  }
  async function until(page, expected) {
    const deadline = Date.now() + 6000
    let seen
    while (Date.now() < deadline) {
      seen = await sides(page)
      if (JSON.stringify(seen) === JSON.stringify(expected)) return
      await sleep(100)
    }
    // The container run keeps /reports as the job's artifact: a picture of the failed state.
    if (process.env.BRIDGEWEB_ACC_CONTAINER === '1')
      await page.screenshot({ path: `/reports/agent-stream-${Date.now()}.png`, fullPage: true }).catch(() => {})
    // What the page shows instead: its regions and the start of its text.
    const regions = await page.getByRole('region').evaluateAll(els => els.map(e => e.getAttribute('aria-label') || e.textContent?.slice(0, 40)))
    const text = (await page.locator('body').innerText({ timeout: 1000 }).catch(e => String(e))).slice(0, 1500)
    assert.deepEqual(seen, expected, `regions: ${JSON.stringify(regions)}\npage: ${text}`)
  }

  // As agents.smoke.mjs: the main transcript's two Agent calls come first.
  send({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  send({ type: 'jsonl:entries', entries: [{ type: 'assistant', uuid: 'spawn', timestamp,
    message: { id: 'msg-spawn', role: 'assistant', content: [spawn('toolu_Alpha', 'Alpha'), spawn('toolu_Beta', 'Beta')] } }] })
  await showAgents(a)
  await until(a, { Alpha: 'Active', Beta: 'Active' })
  for (let i = 0; i < 4; i++) send(index({ alpha: 'running', beta: 'running', gamma: 'running' }))
  const allRunning = { Alpha: 'Active', Beta: 'Active', Gamma: 'Active' }
  await until(a, allRunning)
  working(true)
  await until(a, allRunning)
  // Gamma is nested under Alpha, not a root agent.
  await panel(a).getByRole('tab').filter({ hasText: 'Active' }).click()
  assert.match(await panel(a).getByRole('button').filter({ hasText: 'Gamma' }).getAttribute('class'), /nested/)

  // Tab switch: another chat's panel holds none of these, and coming back loses none.
  const other = await a.evaluate(async () => window.kaminBridge.createTab(await window.kaminBridge.getConfig()))
  await a.evaluate(id => window.kaminBridge.switchTab(id), other)
  await waitForHost(a, 6000, async id => (await window.kaminBridge.getActiveTab()) === id, other)
  send(index({ alpha: 'running', beta: 'running', gamma: 'running' }))
  await until(a, {})
  await a.evaluate(id => window.kaminBridge.switchTab(id), tab.id)
  await waitForHost(a, 6000, async id => (await window.kaminBridge.getActiveTab()) === id, tab.id)
  await until(a, allRunning)

  // A second browser client attaches late and sees the same tree from catch-up.
  const b = await open()
  await showAgents(b)
  await until(b, allRunning)

  // The first client's socket drops; the stream goes on without it.
  const transition = type => window.dispatchEvent(new PageTransitionEvent(type, { persisted: true }))
  await a.evaluate(transition, 'pagehide')
  send(index({ alpha: 'completed', beta: 'running', gamma: 'completed' }))
  await until(b, { Alpha: 'Completed', Beta: 'Active', Gamma: 'Completed' })
  await a.evaluate(transition, 'pageshow')
  await until(a, { Alpha: 'Completed', Beta: 'Active', Gamma: 'Completed' })

  // The last child ends and the turn with it: nothing keeps spinning on either client.
  send(index({ alpha: 'completed', beta: 'failed', gamma: 'completed' }))
  working(false)
  const ended = { Alpha: 'Completed', Beta: 'Completed', Gamma: 'Completed' }
  for (const page of [a, b]) {
    await until(page, ended)
    await page.waitForFunction(() => !window.bridgeCmd.state().working)
    assert.equal(await panel(page).getByRole('status').filter({ hasText: 'Loading agent history…' }).count(), 0)
  }
})
