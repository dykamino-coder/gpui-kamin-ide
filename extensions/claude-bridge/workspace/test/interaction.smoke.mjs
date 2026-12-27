import './linux-browser-only.mjs'
import { rendererReplies } from './fixtures/renderer-replies.mjs'
import { waitForHost } from './fixtures/host-read.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

test('questions survive page replacement and completion shortcuts route to the asking chat', { timeout: 30000 }, async t => {
  const evidence = fixtureEvidence('interaction', {
    modes: {
      ids: ['api:changeClaudePermissionMode', 'send:claude:change-permission-mode',
        'api:changeCodexCollaboration', 'send:codex:change-collaboration'],
      assertion: 'Native modes reject stale choices. Plan restricts tools and requests planning. The legacy API can leave Plan without a default preset.',
    },
    permission: {
      ids: ['api:changePermissionMode', 'send:change-permission-mode', 'api:onPermissionRequest', 'event:permission-request',
        'api:respondPermission', 'send:permission-response', 'api:onPermissionResolved', 'event:permission-resolved',
        'api:onMcpActivity', 'event:mcp-activity'],
      assertion: 'Workspace permission mode gates two real writes, ignores a wrong tab, permits one and denies the other with correlated activity and exact file contents',
    },
    replies: {
      ids: ['send:mcp-respond', 'send:mcp-deny'],
      assertion: 'An SDK client settles a pending legacy prompt once, closes its card, preserves the supplied result or denial and never executes the write.',
    },
    ask: {
      ids: ['tool:AskUserQuestion', 'handler:askUserQuestion', 'api:onAskUserQuestion', 'event:ask-user-question',
        'api:respondAskUser', 'send:ask-user-response', 'api:onAskUserResolved', 'event:ask-user-resolved'],
      assertion: 'The restored card rejects a wrong tab, returns the typed answer once and retires in both views',
    },
    widget: {
      ids: ['tool:ShowWidget', 'handler:showWidget'],
      assertion: 'The acknowledged widget renders inline from the agent transcript with its requested height cap and isolated styles',
    },
    notify: {
      ids: ['tool:PushNotification', 'handler:pushNotification', 'api:onToastRoute', 'event:toast:route'],
      assertion: 'A nonmodal notification preserves focus and Open routes to its originating chat after page replacement',
    },
  })
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const context = await browser.newContext()
  context.setDefaultTimeout(6000)
  async function open() {
    const page = await context.newPage()
    await fixture.openPage(page)
    await page.evaluate(() => {
      const bridge = window.kaminBridge
      window.cards = []
      window.receipts = []
      window.routes = []
      bridge.onAskUserQuestion((tab, card) => window.cards.push({ tab, card }))
      bridge.onAskUserResolved((tab, data) => window.receipts.push({ tab, ...data }))
      bridge.onToastRoute(data => window.routes.push(data))
    })
    return page
  }
  const first = await open()
  const tab = await first.evaluate(async () => window.kaminBridge.createTab(await window.kaminBridge.getConfig()))
  const conversationId = await waitForHost(first, 6000, async id =>
    (await window.kaminBridge.listTabs()).find(t => t.id === id)?.conversationId, tab)
  let page
  await evidence.prove('ask', async () => {
    const question = 'Which colour should we use?'
    const pending = fixture.tool('AskUserQuestion', { question }, conversationId)
    pending.catch(() => {}) // The UI assertion may fail before the peer deadline.
    await first.getByText(question).first().waitFor()
    const card = await first.evaluate(() => window.cards[0])
    assert.equal(card.tab, tab)
    assert.equal(card.card.question, question)
    const requestId = card.card.requestId
    assert.ok(requestId)
    await first.close()
    page = await open()
    const other = await open()
    for (const p of [page, other]) await p.getByText(question).first().waitFor()
    await page.evaluate(id => window.kaminBridge.respondAskUser(id, 'wrong', 'other-tab'), requestId)
    await page.getByPlaceholder('Type your answer...').fill('blue')
    await page.locator('.widget-btn.accept').filter({ hasText: 'Submit' }).click()
    const response = await pending
    assert.equal(response.result.content[0].text, 'The user answered: blue')
    for (const p of [page, other]) {
      await p.waitForFunction(() => window.receipts.length)
      assert.deepEqual(await p.evaluate(() => window.receipts[0]), { tab, requestId })
      await p.getByPlaceholder('Type your answer...').waitFor({ state: 'hidden' })
    }
    await other.evaluate(({ requestId, tab }) => window.kaminBridge.respondAskUser(requestId, 'late', tab), { requestId, tab })
    await other.evaluate(() => window.kaminBridge.listTabs())
    assert.deepEqual(await other.evaluate(() => window.receipts), [{ tab, requestId }])
    const frames = fixture.receivedFrames()
    assert.equal(frames.filter(f => f.type === 'mcp:response' && f.requestId === response.requestId).length, 1)
    assert.equal(frames.some(f => f.type === 'session:submitText'), false)
    await other.close()
  })
  await evidence.prove('notify', async () => {
    const input = page.locator('#prompt-input')
    await input.focus()
    const response = await fixture.tool('PushNotification', { title: 'Fixture', message: 'Work done' }, conversationId)
    assert.equal(response.result.content[0].text, 'Notification sent.')
    const notice = page.locator('.browser-notice').filter({ hasText: 'Fixture — Work done' })
    await notice.waitFor()
    assert.equal(await notice.evaluate(el => el.matches(':modal')), false)
    assert.equal(await input.evaluate(el => document.activeElement === el), true)
    await notice.getByRole('button', { name: 'Open', exact: true }).click()
    await page.waitForFunction(() => window.routes.length)
    assert.deepEqual(await page.evaluate(() => window.routes), [{ tabId: tab }])
    await notice.waitFor({ state: 'hidden' })
  })
  await evidence.prove('widget', async () => {
    const input = { title: 'Test chart', height: 80,
      html: '<style>p { height: 240px; margin: 0 }</style><p>Widget chart data</p>' }
    const response = await fixture.tool('ShowWidget', input, conversationId)
    assert.equal(response.result.content[0].text, 'Widget rendered inline in the chat.')
    fixture.send(conversationId, { type: 'jsonl:status', status: 'watching', replayComplete: true })
    fixture.send(conversationId, { type: 'jsonl:entries', entries: [
      { type: 'assistant', uuid: 'widget-a', _ord: 1, message: { role: 'assistant', content: [
        { type: 'tool_use', id: 'widget-one', name: 'mcp__user-tools__ShowWidget', input },
      ] } },
    ] })
    const chart = page.getByText('Widget chart data', { exact: true })
    await chart.waitFor()
    assert.deepEqual(await chart.evaluate(element => {
      const host = element.getRootNode().host
      return [element.clientHeight, host.clientHeight, getComputedStyle(host).overflowY]
    }), [240, 80, 'auto'])
  })
  await evidence.prove('permission', async () => {
    await page.evaluate(async ({ tab, conversationId }) => {
      const bridge = window.kaminBridge
      window.prompts = []
      window.decisions = []
      window.activity = []
      bridge.onPermissionRequest((id, req) => window.prompts.push({ id, ...req }))
      bridge.onPermissionResolved((id, req) => window.decisions.push({ id, ...req }))
      bridge.onMcpActivity((id, call) => window.activity.push({ id, requestId: call.requestId, status: call.status }))
      bridge.changePermissionMode(tab, 'default', conversationId, true)
      await bridge.listTabs()
    }, { tab, conversationId })
    for (const [index, decision] of ['allow_once', 'deny'].entries()) {
      const file = path.join(fixture.root, decision + '.txt')
      const pending = fixture.callTool('Write', { file_path: file, content: 'approved bytes' }, conversationId)
      pending.catch(() => {})
      await page.waitForFunction(i => window.prompts.length > i, index)
      const prompt = await page.evaluate(i => window.prompts[i], index)
      assert.equal(prompt.id, tab)
      assert.equal(prompt.toolName, 'Write')
      assert.equal(prompt.input.file_path, file)
      const { requestId } = prompt
      await page.evaluate(async id => {
        window.kaminBridge.respondPermission(id, 'allow_once', 'wrong-tab')
        await window.kaminBridge.listTabs()
      }, requestId)
      assert.equal(await page.evaluate(() => window.decisions.length), index)
      await assert.rejects(readFile(file), { code: 'ENOENT' })
      await page.evaluate(args => window.kaminBridge.respondPermission(...args), [requestId, decision, tab])
      const response = await pending
      assert.equal(response.requestId, requestId)
      const status = index ? 'denied' : 'completed'
      await page.waitForFunction(({ requestId, status }) =>
        window.activity.some(c => c.requestId === requestId && c.status === status), { requestId, status })
      assert.deepEqual(await page.evaluate(id => window.decisions.filter(d => d.requestId === id), requestId), [{ id: tab, requestId }])
      const calls = await page.evaluate(id => window.activity.filter(c => c.requestId === id), requestId)
      assert.deepEqual(calls.map(c => [c.id, c.status]), [[tab, 'pending'], [tab, status]])
      if (index) {
        assert.equal(response.type, 'mcp:denied')
        assert.match(response.reason, /User denied permission/)
        await assert.rejects(readFile(file), { code: 'ENOENT' })
      } else {
        assert.equal(response.type, 'mcp:response')
        assert.equal(await readFile(file, 'utf8'), 'approved bytes')
      }
    }
  })
  await evidence.prove('replies', () => rendererReplies(page, fixture, tab, conversationId))
  await evidence.prove('modes', async () => {
    const send = frame => fixture.send(conversationId, { sessionId: conversationId, ...frame })
    const mode = 'session:change-claude-permission-mode'
    const task = 'session:codex-collaboration'
    const native = selected => send({ type: 'session:claude-permissions', available: ['default', 'acceptEdits'], selected })
    native('default')
    await waitForHost(page, 6000, async tab => (await window.kaminBridge.listTabs())
      .find(t => t.id === tab)?.claudePermissions?.selected === 'default', tab)
    await page.evaluate(({ tab, id }) => {
      const api = window.kaminBridge
      api.changeClaudePermissionMode('other', id, 'acceptEdits')
      api.changeClaudePermissionMode(tab, 'expired', 'acceptEdits')
      api.changeClaudePermissionMode(tab, id, 'unavailable')
      api.changeClaudePermissionMode(tab, id, 'acceptEdits')
    }, { tab, id: conversationId })
    assert.deepEqual(await fixture.wait(f => f.type === mode), { type: mode, sessionId: conversationId, mode: 'acceptEdits' })
    send({ type: 'session:claude-permissions', available: ['default', 'acceptEdits'],
      selected: 'default', requested: 'acceptEdits', reason: 'Wait for idle' })
    await waitForHost(page, 6000, async tab => {
      const report = (await window.kaminBridge.listTabs()).find(t => t.id === tab)?.claudePermissions
      return report?.reason === 'Wait for idle' && report.selected === 'default'
    }, tab)
    native('acceptEdits')
    await waitForHost(page, 6000, async tab => (await window.kaminBridge.listTabs())
      .find(t => t.id === tab)?.claudePermissions?.selected === 'acceptEdits', tab)
    const state = selected => ({ available: ['plan'], selected })
    send({ type: 'session:started', engine: 'codex', model: 'gpt-6.3-astra', codexCollaboration: state('default') })
    const confirm = async selected => {
      send({ type: task, codexCollaboration: state(selected) })
      await waitForHost(page, 6000, async ({ tab, selected }) => (await window.kaminBridge.listTabs())
        .find(t => t.id === tab)?.codexCollaboration?.selected === selected, { tab, selected })
    }
    await confirm('default')
    await page.evaluate(tab => window.kaminBridge.changeCodexCollaboration(tab, 'expired', 'plan'), tab)
    const choosePlan = async () => {
      await page.locator('#input-controls .perm-trigger').first().click()
      const row = page.locator('[data-menu-row="console"]')
      await row.hover()
      if (await row.getAttribute('aria-expanded') !== 'true') await row.press('ArrowRight')
      const item = page.getByRole('menuitemradio').filter({ hasText: 'Plan' })
      await item.waitFor()
      assert.equal(await item.isEnabled(), true)
      await item.click()
    }
    const expectMode = async (value, policy) => {
      assert.deepEqual(await fixture.wait(f => f.type === task && f.mode === value),
        { type: task, sessionId: conversationId, mode: value })
      const before = await page.evaluate(async tab => (await window.kaminBridge.listTabs())
        .find(t => t.id === tab)?.codexCollaboration.selected, tab)
      assert.equal(before, value === 'plan' ? 'default' : 'plan')
      await confirm(value)
      const current = await page.evaluate(async tab => (await window.kaminBridge.listTabs()).find(t => t.id === tab), tab)
      assert.equal(current.workspacePermission, policy)
    }
    const previous = await page.evaluate(async tab => (await window.kaminBridge.listTabs()).find(t => t.id === tab), tab)
    await choosePlan()
    await expectMode('plan', 'readOnly')
    await page.evaluate(({ tab, id }) => window.kaminBridge.changeCodexCollaboration(tab, id, 'default'), { tab, id: conversationId })
    await expectMode('default', previous.workspacePermission)
    assert.deepEqual(fixture.receivedFrames().filter(f => f.type === mode || f.type === task)
      .map(f => f.mode), ['acceptEdits', 'plan', 'default'])
  })
  await writeFixture(t, browser, 'interaction', { checks: evidence.finish() })
})
