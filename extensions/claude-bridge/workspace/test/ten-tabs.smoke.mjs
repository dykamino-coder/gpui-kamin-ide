import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'
import { waitForHost } from './fixtures/host-read.mjs'
import { heap } from '../acceptance/browser.mjs'

const count = 10
const timeout = 30000
const restored = async n => {
  const tabs = await window.kaminBridge.listTabs()
  return tabs.length === n && tabs.every(tab => tab.conversationId) && tabs.map(tab => [tab.id, tab.conversationId])
}

for (const rate of [1, 4]) test(`two clients restore ${count} chats and share a single host at CPU x${rate}`, { timeout: 180000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true, sampleMemory: true })
  const browser = await chromium.launch({ headless: true, args: rate === 4 ? ['--disable-gpu', '--disable-gpu-compositing'] : [] })
  t.after(() => browser.close())
  if (rate === 4) {
    const cdp = await browser.newBrowserCDPSession()
    const { gpu } = await cdp.send('SystemInfo.getInfo')
    await cdp.detach()
    assert.match(gpu.featureStatus.gpu_compositing, /software/)
    assert.match(gpu.featureStatus.rasterization, /software/)
  }
  // Only count live workspace sockets. A page may still hold a closed one after reconnect.
  const errors = []
  const open = async (seed = false) => {
    const start = performance.now()
    const page = await browser.newPage({ viewport: { width: !seed && rate === 4 ? 360 : 1280, height: 850 } })
    page.on('pageerror', error => errors.push(error.name))
    page.setDefaultTimeout(timeout)
    await page.route('**/*', route => new URL(route.request().url()).origin === fixture.origin ? route.continue() : route.abort())
    const connections = new Set()
    page.on('websocket', socket => {
      if (new URL(socket.url()).pathname !== '/bridge') return
      connections.add(socket)
      socket.on('close', () => connections.delete(socket))
    })
    if (rate === 4) {
      const session = await page.context().newCDPSession(page)
      await session.send('Emulation.setCPUThrottlingRate', { rate })
    }
    await fixture.openPage(page)
    return { page, connections, start }
  }
  const seed = await open(true)
  let tabs
  for (let n = 1; n <= count; n++) {
    await seed.page.getByRole('button', { name: n === 1 ? 'No folder session' : 'New session', exact: true }).click()
    tabs = await waitForHost(seed.page, timeout, restored, n)
  }
  assert.equal(new Set(tabs.map(t => t[1])).size, count)
  await waitForHost(seed.page, timeout, async n => (await window.kaminBridge.restoreTabsState()).length === n, count)
  const active = await seed.page.evaluate(() => window.kaminBridge.getActiveTab())
  await seed.page.close()
  // The active conversation can reconnect during boot, before a page attaches.
  const offset = fixture.receivedFrames().length
  await fixture.restart()
  const resumes = () => fixture.receivedFrames().slice(offset).filter(f => ['session:create', 'session:resume'].includes(f.type))
  const attach = async () => {
    const view = await open()
    assert.deepEqual(await waitForHost(view.page, timeout, restored, count), tabs)
    assert.equal(await view.page.evaluate(() => window.kaminBridge.getActiveTab()), active)
    await view.page.evaluate(() => {
      window.switched = []
      window.disposeSwitch = window.kaminBridge.onTabSwitched(id => window.switched.push(id))
    })
    view.elapsed = Math.round(performance.now() - view.start)
    return view
  }
  const a = await attach()
  const b = await attach()
  const sample = async (stage, views) => {
    const upstream = fixture.connections()
    const sizes = await Promise.all(views.map(async v => ({
      sockets: v.connections.size, heap: (await heap(v.page.context(), v.page)).usedBytes,
      events: await v.page.evaluate(() => window.switched.length),
    })))
    const host = await fixture.memory()
    t.diagnostic(JSON.stringify({ rate, stage, openMs: [a.elapsed, b.elapsed], upstream, starts: resumes().length,
      views: sizes, hostHeap: host.heapUsed, hostRss: host.rss }))
    assert.ok(sizes.every(v => v.sockets === 1))
    assert.ok(upstream <= count)
  }
  const initial = tabs.find(([id]) => id === active)[1]
  await fixture.waitForPeer(initial)
  await sample('restored', [a, b])
  assert.equal(fixture.connections(), 1, 'background tabs should wait for first activation')
  assert.deepEqual(resumes().map(f => f.conversationId), [initial])
  const tour = async views => {
    for (const [id] of tabs) {
      if (await a.page.evaluate(() => window.kaminBridge.getActiveTab()) === id) continue
      await a.page.evaluate(id => window.kaminBridge.switchTab(id), id)
      await Promise.all(views.map(({ page }) => page.waitForFunction(id => window.switched.at(-1) === id, id)))
    }
  }
  const expected = tabs.map(([id]) => id)
  if (expected[0] === active) expected.shift()
  await tour([a, b])
  for (const view of [a, b]) assert.deepEqual(await view.page.evaluate(() => window.switched), expected)
  for (const [, conversation] of tabs) await fixture.waitForPeer(conversation)
  await sample('all active once', [a, b])
  await b.page.evaluate(() => window.disposeSwitch())
  const seen = await b.page.evaluate(() => window.switched.length)
  await tour([a])
  await sample('second tour', [a, b])
  assert.equal(await b.page.evaluate(() => window.switched.length), seen)
  assert.deepEqual(resumes().map(r => r.conversationId).sort(), tabs.map(t => t[1]).sort())
  await b.page.close()
  await sample('one client left', [a])
  // Closing the window is different from closing its chats.
  assert.equal(fixture.connections(), count)
  await a.page.evaluate(ids => {
    for (const id of ids) window.kaminBridge.closeTab(id)
  }, tabs.slice(0, -1).map(([id]) => id))
  await waitForHost(a.page, timeout, restored, 1)
  await fixture.waitForConnections(1)
  await sample('nine tabs closed', [a])
  await a.page.close()
  assert.deepEqual(errors, [])
})
