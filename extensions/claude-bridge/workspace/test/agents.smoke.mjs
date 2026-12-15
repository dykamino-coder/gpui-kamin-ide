import './linux-browser-only.mjs'
import { firstConversation } from './fixtures/host-read.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'

test('parallel Agent calls never adopt a sibling transcript', { timeout: 30000 }, async t => {
  const boundary = 4 * 1024 * 1024
  const logs = new Map([
    ['alpha', Buffer.from('x'.repeat(boundary - 1) + '🚀')],
    ['beta', Buffer.from('Привет\n')],
  ])
  const requests = []
  const fixture = await previewFixture(t, { conversations: true, onTranscripts(req, res) {
    if (req.headers.authorization !== 'Bearer synthetic-preview-token') return res.writeHead(401).end()
    const url = new URL(req.url, 'http://fixture')
    if (url.pathname === '/api/dashboard/transcripts') {
      return res.end(JSON.stringify({ transcripts: [...logs].map(([conversationId, data]) => ({ conversationId, size: data.length })) }))
    }
    const id = url.pathname.split('/').at(-1)
    const data = logs.get(id)
    if (!data) return res.writeHead(404).end()
    const offset = Number(url.searchParams.get('offset'))
    const len = Number(url.searchParams.get('len'))
    requests.push([id, offset, len])
    res.setHeader('X-Total-Size', data.length)
    res.end(data.subarray(offset, offset + len))
  } })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  const evidence = fixtureEvidence('agents', {
    tree: {
      ids: ['api:onJsonlEntries', 'event:jsonl-entries', 'api:onJsonlStatus', 'event:jsonl-status'],
      assertion: 'The watching tab receives both Agent calls and renders each under Active.',
    },
    bulk: {
      ids: ['api:downloadAllJsonl', 'invoke:jsonl:download-all', 'api:onJsonlDownloadAllProgress', 'event:jsonl:download-all-progress'],
      assertion: 'A bulk export reports byte progress, authenticates each range and preserves UTF-8 split across requests in both downloads.',
    },
    download: {
      ids: ['api:downloadJsonl', 'invoke:jsonl:download', 'api:onJsonlDownloadProgress', 'event:jsonl:download-progress'],
      assertion: 'The selected file downloads with byte progress and exact UTF-8 content beyond the recent reader window.',
    },
    reader: {
      ids: ['api:selectSubagent', 'send:jsonl:subagent-select', 'api:onJsonlSubagentEntries', 'event:jsonl-subagent-entries'],
      assertion: 'Agent call selection waits for the matching file. Late sibling replies stay isolated across reader switches.',
    },
  })
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  await firstConversation(page, 5000)
  const tab = await page.evaluate(async () => {
    const api = window.kaminBridge
    window.events = { batches: [] }
    api.onJsonlStatus((id, data) => { window.events.status = [id, data.status] })
    api.onJsonlEntries((id, entries) => {
      if (entries.some(e => e.uuid === 'spawn')) window.events.main = id
    })
    api.onJsonlSubagentEntries((id, name, entries, file) => {
      window.events.batches.push([id, name, entries[0].uuid, file])
    })
    return (await api.listTabs())[0]
  })
  await fixture.waitForPeer(tab.conversationId)
  const send = frame => fixture.send(tab.conversationId, frame)
  const panel = page.getByRole('region', { name: 'AGENTS', exact: true })
  const row = name => panel.getByRole('button').filter({ hasText: name })
  const timestamp = new Date().toISOString()
  const type = 'general-purpose'
  const agents = ['Alpha', 'Beta']
  const file = name => name === 'Alpha' ? 'a4799b980839466df' : 'af475431606b163a2'
  await evidence.prove('tree', async () => {
    send({ type: 'jsonl:status', status: 'watching', replayComplete: true })
    send({ type: 'jsonl:entries', entries: [{ type: 'assistant', uuid: 'spawn', timestamp,
      message: { id: 'msg-spawn', role: 'assistant', content: agents.map(description => ({
        type: 'tool_use', name: 'Agent', id: 'toolu_' + description, input: { subagent_type: type, description },
      })) } }] })
    await page.setViewportSize({ width: 320, height: 860 })
    await page.getByRole('button', { name: 'Show Agents', exact: true }).click()
    for (const agent of agents) await row(agent).waitFor()
    const data = await page.evaluate(() => window.events)
    assert.deepEqual(data.status, [tab.id, 'watching'])
    assert.equal(data.main, tab.id)
  })
  await evidence.prove('reader', async () => {
    const waitSelection = agentId => fixture.wait(f => f.type === 'jsonl:subagent-select' && f.agentId === agentId)
    const batch = async (name, uuid, count) => {
      const agentId = 'agent-' + file(name)
      send({ type: 'jsonl:subagent-entries', agentId, agentName: type, entries: [
        { type: 'assistant', isSidechain: true, uuid, timestamp, _toolUseId: 'toolu_' + name,
          message: { id: uuid, role: 'assistant', content: [{ type: 'text', text: uuid }] } },
      ] })
      await page.waitForFunction(n => window.events.batches.length >= n, count)
      assert.deepEqual(await page.evaluate(() => window.events.batches.at(-1)), [tab.id, type, uuid, agentId])
    }
    await row('Alpha').click()
    await waitSelection('toolu_Alpha')
    await batch('Beta', 'beta-first', 1)
    const loading = panel.getByRole('status').filter({ hasText: 'Loading agent history…' })
    await loading.waitFor()
    assert.doesNotMatch(await panel.innerText(), /beta-first/)
    assert.equal(await panel.locator('[data-tooltip="Download full agent transcript"]').count(), 0)
    await batch('Alpha', 'alpha-answer', 2)
    await panel.getByText('alpha-answer', { exact: true }).waitFor()
    assert.equal(await loading.count(), 0)
    assert.doesNotMatch(await panel.innerText(), /beta-first/)
    await waitSelection(file('Alpha'))
    assert.ok(!fixture.receivedFrames().some(f => f.type === 'jsonl:subagent-select' && f.agentId === file('Beta')))
    await row('Agents').click()
    await row('Beta').click()
    await waitSelection(file('Beta'))
    await batch('Alpha', 'alpha-late', 3)
    await panel.getByText('beta-first', { exact: true }).waitFor()
    assert.doesNotMatch(await panel.innerText(), /alpha-/)
    await row('Agents').click()
    await row('Alpha').click()
    await panel.getByText('alpha-late', { exact: true }).waitFor()
    assert.doesNotMatch(await panel.innerText(), /beta-first/)
  })
  await evidence.prove('download', async () => {
    await page.evaluate(() => {
      window.events.progress = []
      window.kaminBridge.onJsonlDownloadProgress((id, p) => window.events.progress.push([id, p.received, p.total]))
    })
    const button = panel.locator('[data-tooltip="Download full agent transcript"]')
    await button.click()
    const cancelled = await fixture.wait(f => f.type === 'jsonl:download-request')
    send({ type: 'jsonl:download-response', transferId: cancelled.transferId, fileName: 'cancel.jsonl', content: 'cancel' })
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await button.click()
    const request = await fixture.wait(f => f.type === 'jsonl:download-request' && f.transferId !== cancelled.transferId)
    assert.equal(request.agentId, file('Alpha'))
    assert.ok(request.transferId)
    const fileName = request.agentId + '.jsonl'
    const parts = Array.from({ length: 48 }, (_, index) => JSON.stringify({
      uuid: 'history-' + index, message: { role: 'user', content: 'Привет 🚀 ' + 'x'.repeat(256 * 1024) },
    }) + '\n')
    const total = Buffer.byteLength(parts.join(''))
    const frame = (type, data) => send({ type, fileName, transferId: request.transferId, total, ...data })
    frame('jsonl:download-begin')
    let sent = 0
    for (const chunk of parts) {
      sent += Buffer.byteLength(chunk)
      frame('jsonl:download-chunk', { chunk, sent })
    }
    frame('jsonl:download-end', { sent })
    const ready = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download', exact: true }).click()
    const download = await ready
    assert.equal(download.suggestedFilename(), fileName)
    assert.ok(new URL(download.url()).pathname.startsWith('/bridge/export/'))
    const chunks = []
    for await (const chunk of await download.createReadStream()) chunks.push(chunk)
    assert.ok(Buffer.concat(chunks).equals(Buffer.from(parts.join(''))))
    const progress = await page.evaluate(() => window.events.progress)
    assert.deepEqual(progress[0], [tab.id, 0, total])
    assert.deepEqual(progress.at(-1), [tab.id, total, total])
  })
  await evidence.prove('bulk', async () => {
    await panel.locator('[data-tooltip="Session log saved"]').waitFor()
    await page.evaluate(() => {
      const api = window.kaminBridge
      window.events.bulk = []
      api.onJsonlDownloadAllProgress(p => window.events.bulk.push([p.conversationId, p.fileIndex, p.bytes]))
      void api.downloadAllJsonl().then(r => { window.events.result = r })
    })
    const names = []
    for (let i = 0; i < logs.size; i++) {
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: 'Download', exact: true }).click(),
      ])
      const name = download.suggestedFilename()
      names.push(name)
      const chunks = []
      for await (const chunk of await download.createReadStream()) chunks.push(chunk)
      assert.ok(Buffer.concat(chunks).equals(logs.get(name.replace(/\.jsonl$/, ''))))
    }
    assert.deepEqual(names.sort(), ['alpha.jsonl', 'beta.jsonl'])
    await page.waitForFunction(() => window.events.result)
    const { bulk, result } = await page.evaluate(() => window.events)
    assert.equal(result.success, true)
    assert.equal(result.count, 2)
    assert.deepEqual(requests, [['alpha', 0, boundary], ['alpha', boundary, 3], ['beta', 0, boundary]])
    assert.deepEqual(bulk, [['alpha', 0, boundary], ['alpha', 1, boundary + 3], ['beta', 2, logs.get('beta').length]])
  })
  await writeFixture(t, browser, 'agents', { kind: 'partial-agents-execution', checks: evidence.finish() })
})
