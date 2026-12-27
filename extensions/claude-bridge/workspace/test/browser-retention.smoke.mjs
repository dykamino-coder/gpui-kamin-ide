import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { gzipSync, brotliCompressSync } from 'node:zlib'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { waitForRenderedReply } from '../acceptance/retention.mjs'
import { heap } from '../acceptance/browser.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

// Синтетический upstream; настоящий BridgeHost, auth/WS и production UI.
// Это page-JS regression budget, а не receipt полного actual-model контракта.
test('long transcript stays bounded through zero-page output and five fresh reattachments', { timeout: 120000 }, async t => {
  await reportBundle(t)
  await runRetention(t, false)
})

test('long transcript on a 360px software renderer at 4x CPU slowdown', { timeout: 120000 }, async t => {
  await runRetention(t, true)
})

async function checkScrollWindow(page) {
  const panel = page.locator('.chat-panel').filter({ has: page.locator('.jsonl-entry') })
  const count = await panel.locator('.jsonl-entry').count()
  assert.ok(count <= 48, 'A fresh page mounted too many offscreen rows')
  const earlier = panel.getByText('Record 9900:', { exact: false })
  assert.equal(await earlier.count(), 0)
  await panel.hover()
  // The first wheel expands a short tail and preserves its reading anchor.
  // Walk the virtual window to the target instead of assuming the whole
  // previous page stays mounted after a jump to the beginning.
  await page.mouse.wheel(0, -1000000)
  await panel.getByText('Record 9970:', { exact: false }).first().waitFor({ state: 'attached' })
  // A step passes 1200 px of real text, under two records on the narrow page:
  // the page used to skip several more, their heights still guessed.
  let above = Infinity
  for (let step = 0; step < 96 && !(await earlier.count()); step++) {
    const [first, reading] = await panel.evaluate(host => {
      const top = host.getBoundingClientRect().top
      const rows = [...host.querySelectorAll('.jsonl-entry')]
      const visible = rows.find(row => row.getBoundingClientRect().bottom > top)
      return [rows[0], visible].map(row => Number(row?.textContent.match(/Record (\d+):/)?.[1]))
    })
    const direction = first < 9900 ? 1 : -1
    if (direction < 0 && reading) {
      assert.ok(reading <= above, `the way up went back from record ${above} to ${reading}`)
      above = reading
    }
    await page.mouse.wheel(0, direction * 1200)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  }
  await earlier.first().waitFor({ state: 'attached' })
  await earlier.first().scrollIntoViewIfNeeded()
  await earlier.first().waitFor({ state: 'visible' })
  await panel.evaluate(host => { host.scrollTop = host.scrollHeight })
  await page.waitForFunction(n => document.querySelectorAll('.jsonl-entry').length === n, count)
  await waitForRenderedReply(page, 'Record 10000:')
}

async function reportBundle(t) {
  const assets = fileURLToPath(new URL('../../webview/dist/browser/', import.meta.url))
  const scripts = await Promise.all((await readdir(assets, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name.endsWith('.js'))
    .map(entry => readFile(path.join(entry.parentPath, entry.name))))
  t.diagnostic(JSON.stringify({ measurement: 'retention-production-js-bundle', chunks: scripts.length,
    rawBytes: scripts.reduce((sum, bytes) => sum + bytes.length, 0),
    gzipBytes: scripts.reduce((sum, bytes) => sum + gzipSync(bytes).length, 0),
    brotliBytes: scripts.reduce((sum, bytes) => sum + brotliCompressSync(bytes).length, 0) }))
}

async function runRetention(t, constrained) {
  const viewport = constrained ? { width: 360, height: 760 } : { width: 1440, height: 1000 }
  const fixture = await previewFixture(t, { conversations: true, holdSync: true, sampleMemory: true })
  const browser = await chromium.launch({ headless: true,
    args: constrained ? ['--disable-gpu', '--disable-gpu-compositing'] : [] })
  t.after(() => browser.close())
  const context = await browser.newContext({ viewport })
  if (constrained) {
    const session = await browser.newBrowserCDPSession()
    const { gpu } = await session.send('SystemInfo.getInfo')
    await session.detach()
    const { gpu_compositing, rasterization } = gpu.featureStatus
    t.diagnostic(JSON.stringify({ measurement: 'software-renderer', gpu_compositing, rasterization }))
    assert.match(gpu_compositing, /software/)
    assert.match(rasterization, /software/)
  }
  const errors = []
  context.on('page', page => page.on('pageerror', () => errors.push('UNEXPECTED_PAGE_ERROR')))
  await context.route('**/*', route => new URL(route.request().url()).origin === fixture.origin
    ? route.continue() : route.abort())
  t.diagnostic(JSON.stringify({ measurement: 'retention-environment', browser: browser.version(), viewport, cpuSlowdown: constrained ? 4 : 1,
    source: process.env.BRIDGEWEB_ACC_SOURCE, sourceDirty: process.env.BRIDGEWEB_ACC_SOURCE_DIRTY,
    upstream: 'synthetic', host: 'shared BridgeHost', platform: process.platform }))
  async function open() {
    const page = await context.newPage()
    page.setDefaultTimeout(20000)
    if (constrained) {
      // Throttling belongs to the target. A fresh page needs its own session until close.
      const session = await context.newCDPSession(page)
      await session.send('Emulation.setCPUThrottlingRate', { rate: 4 })
    }
    await fixture.openPage(page)
    assert.equal(await page.evaluate(() => innerWidth), viewport.width)
    return page
  }
  const samples = []
  async function measure(page, stage) {
    const sample = { measurement: 'retention-page-js-heap', stage, ...await heap(context, page) }
    const host = await fixture.memory()
    t.diagnostic(JSON.stringify({ measurement: 'retention-host-post-gc', stage, ...host }))
    sample.hostHeap = host.heapUsed
    samples.push(sample)
    t.diagnostic(JSON.stringify(sample))
    assert.ok(sample.usedBytes < 128 * 1024 * 1024, `${stage}: post-GC page heap exceeds 128 MiB`)
  }
  let page = await open()
  await measure(page, 'startup')
  if (constrained) await page.getByRole('button', { name: 'Toggle sessions sidebar' }).click()
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  await fixture.waitForSync()
  await page.evaluate(async () => {
    const id = (await window.kaminBridge.listTabs())[0].id
    window.kaminBridge.switchTab(id)
    window.kaminBridge.switchTab(id)
    await window.kaminBridge.getActiveTab() // Same-socket dispatch barrier.
  })
  assert.equal(fixture.receivedFrames().filter(frame => ['session:create', 'session:resume'].includes(frame.type)).length,
    0, 'Activation must wait for initial user/project sync')
  await fixture.releaseSync()
  let tab
  const deadline = Date.now() + 20000
  while (!(tab = (await page.evaluate(() => window.kaminBridge.listTabs()))[0])?.conversationId) {
    assert.ok(Date.now() < deadline, 'Shared session identity timed out')
    await sleep(50)
  }
  const text = 'Synthetic long-turn retention workload'
  await page.evaluate(({ id, text }) => window.kaminBridge.submitText(id, text, 'retention-submit'), { id: tab.id, text })
  await fixture.wait(frame => frame.type === 'session:submitText' && frame.submissionId === 'retention-submit')
  fixture.send(tab.conversationId, { type: 'session:submission', id: 'retention-submit', state: 'fallback', cancelable: false })
  fixture.send(tab.conversationId, { type: 'jsonl:status', status: 'watching', replayComplete: true })
  const activity = { type: 'session:activity', sessionId: tab.conversationId, hookDriven: true }
  fixture.send(tab.conversationId, { ...activity, isWorking: true, promptReady: false })
  await page.waitForFunction(() => window.bridgeCmd.state().working && !window.bridgeCmd.state().promptReady)
  const queued = 'Follow-up while the first reply is streaming'
  function row(n) {
    const prompt = n === 1 ? text : n === 9999 ? queued : undefined
    const role = prompt ? 'user' : 'assistant'
    return { type: role, uuid: `retention-${n}`, _ord: n,
      parentUuid: n === 1 ? null : `retention-${n - 1}`, timestamp: '2026-11-10T00:00:00Z',
      message: { id: `retention-message-${n}`, role,
        content: prompt ?? [{ type: 'text', text: `Record ${n}: ${'bounded prose '.repeat(80)}` }] } }
  }
  async function sendRange(from, to) {
    for (let start = from; start <= to; start += 250) {
      fixture.send(tab.conversationId, { type: 'jsonl:entries', entries:
        Array.from({ length: Math.min(250, to - start + 1) }, (_, i) => row(start + i)) })
      await sleep(10)
    }
  }
  async function tail(page, newest, stage, started, minimum = 4000, maximum = 4500) {
    // Ждём размер проекции, а не только появление последнего UUID.
    await page.waitForFunction(({ id, newest, minimum, maximum }) => {
      const entries = window.__jsonlEntries?.[id] ?? []
      return entries.at(-1)?.uuid === `retention-${newest}` && entries.length >= minimum && entries.length <= maximum
    }, { id: tab.id, newest, minimum, maximum })
    const projectedMs = performance.now() - started
    await waitForRenderedReply(page, 'Record ' + newest + ':')
    const renderedMs = performance.now() - started
    const snapshot = await page.evaluate(id => {
      const rows = window.__jsonlEntries[id]
      return { count: rows.length, ids: rows.map(row => row.uuid), ords: rows.map(row => row._ord),
        mounted: document.querySelectorAll('.jsonl-entry').length, overflow: document.documentElement.scrollWidth - innerWidth }
    }, tab.id)
    assert.ok(snapshot.overflow <= 0, `${stage}: horizontal page overflow`)
    assert.ok(snapshot.count >= minimum && snapshot.count <= maximum, `${stage}: resident tail bounds`)
    assert.equal(new Set(snapshot.ids).size, snapshot.count, `${stage}: duplicate UUIDs`)
    assert.deepEqual(snapshot.ords, Array.from({ length: snapshot.count }, (_, i) => newest - snapshot.count + i + 1),
      `${stage}: contiguous newest tail survives reattachment`)
    assert.ok(snapshot.mounted > 0 && snapshot.mounted <= 150, `${stage}: mounted row window`)
    t.diagnostic(JSON.stringify({ measurement: 'retention-tail', stage, projectedMs, renderedMs, resident: snapshot.count, mounted: snapshot.mounted }))
    await measure(page, stage)
  }
  const input = page.locator('#prompt-input')
  await input.focus()
  const started = performance.now()
  const first = page.locator('.jsonl-entry').first().waitFor({ state: 'visible' }).then(() => performance.now() - started)
  const typing = async () => {
    await sendRange(1, 8000)
    const sentMs = performance.now() - started
    const key = performance.now()
    await page.keyboard.type('x')
    const keyMs = performance.now() - key
    assert.equal(await input.inputValue(), 'x')
    await page.keyboard.press('Backspace')
    return { sentMs, keyMs }
  }
  const [firstVisibleMs, timing] = await Promise.all([first, typing()])
  t.diagnostic(JSON.stringify({ measurement: 'retention-input', firstVisibleMs, ...timing }))
  await tail(page, 8000, 'attached-8000', started)
  await page.evaluate(({ id, queued }) => window.kaminBridge.submitText(id, queued, 'follow-up'), { id: tab.id, queued })
  await fixture.wait(frame => frame.type === 'session:submitText' && frame.submissionId === 'follow-up')
  fixture.send(tab.conversationId, { type: 'session:submission', id: 'follow-up', state: 'fallback', cancelable: false })
  await page.waitForFunction(() => window.bridgeCmd.state().queued === 1)
  await page.close()
  assert.equal(context.pages().length, 0)
  await sendRange(8001, 9998)
  // A reconnect supplies the file offset of an already delivered live prompt.
  // Its duplicate must not displace the last answer or shrink the 200-row tail.
  fixture.send(tab.conversationId, { type: 'jsonl:entries', entries: [{ ...row(9999), _ord: undefined }] })
  fixture.send(tab.conversationId, { type: 'jsonl:entries', replay: true,
    entries: [9999, 10000].map(n => ({ ...row(n), _pos: n })) })
  // Roll the entire raw host cache out with no page attached. All five
  // reopens must still see the newest 200 visible messages in file order.
  for (let start = 10001; start <= 31000; start += 250) {
    fixture.send(tab.conversationId, { type: 'jsonl:entries', entries: Array.from({ length: 250 }, (_, i) =>
      ({ type: 'api-request', _ord: start + i, uuid: 'telemetry-' + (start + i) })) })
    await sleep(5)
  }
  // Ответ общего tool-handler доказывает обработку предыдущих кадров без страницы.
  const response = await fixture.tool('Bash', { command: 'printf retention-zero-page', timeout: 1000 })
  assert.match(JSON.stringify(response.result), /retention-zero-page/, 'Shared Bash must return its real stdout')
  fixture.send(tab.conversationId, { ...activity, isWorking: false, promptReady: true })
  // The host must settle the queue before any page can reconcile it locally.
  const limit = Date.now() + 15000
  for (;;) {
    const journal = JSON.parse(await readFile(path.join(fixture.root, 'storage/workspace-submissions-v2.json'), 'utf8'))
    const item = journal.submissions.find(s => s.receipt.id === 'follow-up')
    if (item?.receipt.fallbackQueue?.consumed) break
    assert.ok(Date.now() < limit, 'Host did not consume the queued follow-up with zero pages')
    await sleep(50)
  }
  for (let cycle = 1; cycle <= 5; cycle++) {
    const opened = performance.now()
    page = await open()
    await tail(page, 10000, `reattach-${cycle}`, opened, 200, 200)
    await page.waitForFunction(() => !window.bridgeCmd.state().working && window.bridgeCmd.state().promptReady)
    assert.equal(await page.evaluate(() => window.bridgeCmd.state().queued), 0)
    assert.equal(await page.locator('.jsonl-entry-user').filter({ hasText: queued }).count(), 1)
    if (cycle === 5) await checkScrollWindow(page)
    await page.close()
    assert.equal(context.pages().length, 0)
  }
  const reattached = samples.filter(sample => sample.stage.startsWith('reattach-'))
  const spread = values => Math.max(...values) - Math.min(...values)
  const usedBytes = spread(reattached.map(sample => sample.usedBytes))
  const hostBytes = spread(reattached.map(sample => sample.hostHeap))
  t.diagnostic(JSON.stringify({ measurement: 'retention-reattach-spread', cycles: reattached.length, usedBytes, hostBytes }))
  assert.ok(usedBytes <= 16 * 1024 * 1024, 'Equal-tail fresh-page post-GC heaps span more than 16 MiB')
  assert.ok(hostBytes <= 16 * 1024 * 1024, 'Equal-tail host post-GC heaps span more than 16 MiB')
  const frames = fixture.receivedFrames()
  assert.deepEqual(frames.filter(frame => frame.type === 'session:submitText').map(frame => frame.submissionId),
    ['retention-submit', 'follow-up'], 'Reattach must not resubmit')
  assert.equal(frames.filter(frame => frame.type === 'session:interrupt').length, 0, 'Detach must not interrupt')
  assert.equal(frames.filter(frame => ['session:create', 'session:resume'].includes(frame.type)).length, 1,
    'Reattach must reuse the live host session')
  assert.deepEqual(errors, [])
}
