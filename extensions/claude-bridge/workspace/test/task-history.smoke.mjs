import './linux-browser-only.mjs'
import { firstConversation } from './fixtures/host-read.mjs'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

test('plan and todos follow rapid edits and refusals across desktop and compact windows', { timeout: 35000 }, async t => {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const fixture = await previewFixture(t, { conversations: true })
  const desk = await browser.newPage()
  const small = await browser.newPage({ viewport: { width: 320, height: 760 } })
  for (const page of [desk, small]) page.setDefaultTimeout(6000)
  await fixture.openPage(desk)
  await desk.getByRole('button', { name: 'No folder session', exact: true }).click()
  const { conversationId } = await firstConversation(desk, 6000)
  await fixture.waitForPeer(conversationId)
  await fixture.openPage(small)
  await small.getByRole('button', { name: 'Show Agents', exact: true }).click()
  const pane = page => page.getByRole('region', { name: 'Agents', exact: true })
  const select = (page, name) => pane(page).getByRole('tab', { name, exact: true }).click()
  const check = (page, text) => pane(page).getByText(text, { exact: true }).waitFor()
  await select(desk, 'Plan')
  await select(small, 'Todos')
  let ord = 0
  const send = (role, content) => {
    const row = { type: role, uuid: 'task-row-' + ++ord, _ord: ord, message: { role, content } }
    fixture.send(conversationId, { type: 'jsonl:entries', entries: [row] })
  }
  const tool = (id, name, input) => ({ type: 'tool_use', name, id, input })
  const todo = i => tool('todo-' + i, 'mcp__user-tools__TodoWrite', { todos: [{ status: 'pending', content: 'Todo ' + i }] })
  const edit = i => tool('edit-' + i, 'TaskUpdate', { taskId: '53', subject: 'Plan ' + i })
  const denied = tool_use_id => ({ type: 'tool_result', tool_use_id, is_error: true, content: 'denied' })
  fixture.send(conversationId, { type: 'jsonl:status', status: 'watching', replayComplete: true })
  send('assistant', [tool('create', 'TaskCreate', { subject: 'Plan 0' }), todo(0)])
  send('user', [{ type: 'tool_result', tool_use_id: 'create', content: 'Task #53 created successfully' }])
  await Promise.all([check(desk, 'Plan 0'), check(small, 'Todo 0')])
  const start = performance.now()
  for (let i = 1; i <= 25; i++) send('assistant', [edit(i), todo(i)])
  await Promise.all([check(desk, 'Plan 25'), check(small, 'Todo 25')])
  t.diagnostic('25 paired updates to both windows in ' + Math.ceil(performance.now() - start) + ' ms')
  send('user', [denied('edit-25'), denied('todo-25')])
  await Promise.all([check(desk, 'Plan 24'), check(small, 'Todo 24')])
  await select(desk, 'Todos')
  await select(small, 'Plan')
  await Promise.all([check(desk, 'Todo 24'), check(small, 'Plan 24')])
  const corrected = performance.now()
  send('user', ['todo-25', 'edit-25'].map(tool_use_id => ({ type: 'tool_result', tool_use_id, content: 'ok' })))
  await Promise.all([check(desk, 'Todo 25'), check(small, 'Plan 25')])
  t.diagnostic('Corrected receipts visible in both windows in ' + Math.ceil(performance.now() - corrected) + ' ms')
  for (const page of [desk, small]) {
    assert.ok(await pane(page).locator('.ws-agent-sections').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  }
})

test('two chat windows agree on tasks and selected tool history', { timeout: 35000 }, async t => {
  const evidence = fixtureEvidence('task-history', {
    list: { ids: ['api:commandAction', 'send:commands:action', 'api:onCommandsSnapshot', 'event:commands:snapshot',
      'forward:packages/host/page-host.ts#channel'],
      assertion: 'Both views receive only current-session tasks, and clearing completed tasks keeps the running one.' },
    output: { ids: ['api:onCommandOutput', 'event:commands:output'],
      assertion: 'The requested remote command output reaches both windows tagged with the originating tab and command.' },
    open: { ids: ['api:openToolUsage', 'send:toolusage:open', 'api:onToolUsageOpen', 'event:toolusage-open'],
      assertion: 'Opening a tool broadcasts the selected tool name once per attached window.' },
    background: { ids: ['forward:packages/contracts/page-events.ts#channel'],
      assertion: 'Creating another chat mutes the old transcript. Both windows recover withheld history before activation and resume an in-flight stream once.' },
    history: { ids: ['api:getToolUsageEntries', 'invoke:toolusage:entries'],
      assertion: 'Mixed messages return only the requested tool and its paired result in both windows, with no leakage to an unknown tab.' },
  })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const fixture = await previewFixture(t, { conversations: true })
  const first = await browser.newPage()
  const second = await browser.newPage()
  const pages = [first, second]
  const previews = []
  for (const page of pages) page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    const frame = String(payload)
    if (frame.includes('jsonl-entries') && frame.includes('preview-start')) {
      previews.push({ bytes: Buffer.byteLength(frame), full: frame.includes('preview-end') })
    }
  }))
  for (const page of pages) page.setDefaultTimeout(6000)
  await fixture.openPage(first)
  await first.getByRole('button', { name: 'No folder session', exact: true }).click()
  const deadline = Date.now() + 6000
  let tab
  while (!tab?.conversationId) {
    assert.ok(Date.now() < deadline, 'Missing conversation')
    await sleep(50)
    tab = await first.evaluate(async () => (await window.kaminBridge.listTabs())[0])
  }
  const { id, conversationId: sessionId } = tab
  await fixture.waitForPeer(sessionId)
  await fixture.openPage(second)
  for (const page of pages) await page.evaluate(() => {
    const b = window.kaminBridge
    window.tasks = []
    window.outputs = []
    window.opened = []
    b.onCommandsSnapshot((tab, snapshot) => window.tasks.push({ tab, ...snapshot }))
    b.onCommandOutput((tab, output) => window.outputs.push({ tab, ...output }))
    b.onToolUsageOpen(name => window.opened.push(name))
  })
  const action = (action, command) => first.evaluate(([id, action, command]) =>
    window.kaminBridge.commandAction(id, action, command), [id, action, command])
  const active = { id: 'task:1', background: true, status: 'running', command: 'echo ready', tool: 'Bash', startedAt: 2 }
  const done = { ...active, startedAt: 1, id: 'task:2', status: 'completed', exitCode: 0 }
  await evidence.prove('list', async () => {
    await action('list', 'refresh')
    await fixture.wait(frame => frame.type === 'commands:list')
    fixture.send(sessionId, { type: 'commands:snapshot', snapshot: { sessionId: 'stale', commands: [done] } })
    fixture.send(sessionId, { type: 'commands:snapshot', snapshot: { sessionId, commands: [active, done] } })
    // A Commands view that mounts or shows again in either window asks for the
    // snapshot once more (TabCommands.list with force) and every window of the tab
    // receives it: the same snapshot may repeat, a different one may not.
    for (const page of pages) {
      await page.waitForFunction(() => window.tasks.some(s => s.serverAvailable))
      const available = await page.evaluate(() => window.tasks.filter(s => s.serverAvailable))
      for (const snapshot of available) {
        assert.deepEqual(snapshot, { tab: id, sessionId, serverAvailable: true, commands: [done, active] })
      }
    }
    await action('clear')
    await fixture.wait(frame => frame.type === 'commands:clear')
    for (const page of pages) {
      await page.waitForFunction(() => window.tasks.at(-1)?.commands.length === 1)
      assert.deepEqual(await page.evaluate(() => window.tasks.at(-1).commands), [active])
    }
  })
  await evidence.prove('output', async () => {
    await action('output', active.id)
    await fixture.wait(frame => frame.type === 'commands:output' && frame.id === active.id)
    fixture.send(sessionId, { type: 'commands:output', id: active.id, output: 'ready Ω' })
    for (const page of pages) {
      await page.waitForFunction(() => window.outputs.length)
      assert.deepEqual(await page.evaluate(() => window.outputs), [{ tab: id, id: active.id, output: 'ready Ω' }])
    }
  })
  await evidence.prove('open', async () => {
    await first.evaluate(() => {
      for (const value of [null, 1, ' ', 'Read']) window.kaminBridge.openToolUsage(value)
    })
    for (const page of pages) {
      await page.waitForFunction(() => window.opened.length)
      assert.deepEqual(await page.evaluate(() => window.opened), ['Read'])
    }
  })
  await evidence.prove('history', async () => {
    const read = { type: 'tool_use', id: 'a', name: 'mcp__my_tools__Read', input: { file_path: 'example' } }
    const result = { type: 'tool_result', tool_use_id: 'a', content: 'preview-start' + 'x'.repeat(400_000) + 'preview-end' }
    fixture.send(sessionId, { type: 'jsonl:status', status: 'watching', replayComplete: true })
    fixture.send(sessionId, { type: 'jsonl:entries', entries: [
      { type: 'assistant', uuid: 'calls', _ord: 1, message: { role: 'assistant', content:
        [read, { ...read, name: 'Grep', id: 'b', input: { pattern: 'fixture' } }] } },
      { type: 'user', uuid: 'results', _ord: 2, message: { role: 'user', content:
        [{ ...result, tool_use_id: 'b', content: 'unrelated' }, result] } },
    ] })
    // A later command result provides a barrier on the same upstream socket.
    fixture.send(sessionId, { type: 'commands:output', id: active.id, output: 'history received' })
    for (const page of pages) {
      await page.waitForFunction(() => window.outputs.at(-1)?.output === 'history received')
      await page.waitForFunction(id => window.__jsonlEntries?.[id]?.some(row => row.uuid === 'results'), id)
      const rows = await page.evaluate(id => window.kaminBridge.getToolUsageEntries(id, 'Read'), id)
      assert.deepEqual(rows.map(row => row.message.content), [[read], [result]])
      assert.deepEqual(await page.evaluate(() => window.kaminBridge.getToolUsageEntries('unknown', 'Read')), [])
    }
    assert.equal(previews.length, pages.length)
    assert.ok(previews.every(p => p.bytes < 20_000 && !p.full))
    t.diagnostic(JSON.stringify({ resultBytes: result.content.length, previews }))
  })
  await evidence.prove('background', async () => {
    for (const page of pages) {
      await page.waitForFunction(id => window.__jsonlEntries?.[id]?.some(row => row.uuid === 'calls'), id)
      await page.evaluate(id => {
        const b = window.kaminBridge
        window.timeline = []
        b.onTabSwitched(tab => window.timeline.push(['switch', tab]))
        b.onJsonlEntries((tab, rows) => {
          if (tab === id && rows.some(r => r.uuid === 'missed')) window.timeline.push(['missed'])
        })
        b.onJsonlStatus((tab, state) => {
          if (tab === id && state.replayComplete !== undefined) window.timeline.push(['status', state.replayComplete])
        })
        b.onStreamingEntry((tab, entry) => {
          if (tab === id) window.timeline.push(['stream', entry.message.content[0].text])
        })
      }, id)
    }
    const other = await first.evaluate(async () => window.kaminBridge.createTab(await window.kaminBridge.getConfig()))
    const switched = async target => {
      for (const page of pages) await page.waitForFunction(target =>
        window.timeline.some(([kind, tab]) => kind === 'switch' && tab === target), target)
    }
    const barrier = async output => {
      fixture.send(sessionId, { type: 'commands:output', id: active.id, output })
      for (const page of pages) await page.waitForFunction(value => window.outputs.at(-1)?.output === value, output)
    }
    const clear = async () => {
      for (const page of pages) await page.evaluate(() => { window.timeline = [] })
    }
    const select = async target => {
      await first.evaluate(id => window.kaminBridge.switchTab(id), target)
      await switched(target)
    }
    await switched(other)
    await clear()
    fixture.send(sessionId, { type: 'jsonl:entries', entries: [{ type: 'user', uuid: 'missed', _ord: 3,
      message: { role: 'user', content: 'Background history' } }] })
    await barrier('background received')
    for (const page of pages) assert.deepEqual(await page.evaluate(() => window.timeline), [])
    await select(id)
    for (const page of pages) {
      const events = await page.evaluate(() => window.timeline)
      // A plain append to an intact tail needs no replay or reset of the live flag.
      assert.deepEqual(events, [['missed'], ['switch', id]])
      await page.waitForFunction(id => window.__jsonlEntries[id]?.some(row => row.uuid === 'missed'), id)
    }
    await clear()
    await select(other)
    await clear()
    fixture.send(sessionId, { type: 'streaming:entry', sessionId, entry: { __streaming: true, type: 'assistant', uuid: 'live',
      message: { id: 'pending', role: 'assistant', content: [{ type: 'text', text: 'unfinished' }] } } })
    fixture.send(sessionId, { type: 'streaming:delta', sessionId, msgId: 'pending', blockIdx: 0, kind: 'text', appendText: '-text' })
    await barrier('live received')
    for (const page of pages) assert.deepEqual(await page.evaluate(() => window.timeline), [])
    await select(id)
    for (const page of pages) {
      assert.deepEqual(await page.evaluate(() => window.timeline.slice(0, 2)), [['stream', 'unfinished-text'], ['switch', id]])
      await page.locator('.chat-panel').getByText('unfinished-text', { exact: true }).waitFor()
      assert.equal(await page.evaluate(id => window.__jsonlEntries[id].filter(row => row.uuid === 'missed').length, id), 1)
    }
  })
  await second.close()
  await first.evaluate(() => window.kaminBridge.openToolUsage('Bash'))
  await first.waitForFunction(() => window.opened.length > 1)
  assert.deepEqual(await first.evaluate(() => window.opened), ['Read', 'Bash'])
  await writeFixture(t, browser, 'task-history', { kind: 'partial-task-history', checks: evidence.finish() })
})
