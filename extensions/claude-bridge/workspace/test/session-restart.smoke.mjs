import './linux-browser-only.mjs'
import { waitForHost } from './fixtures/host-read.mjs'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'

test('browser restores named open sessions, selection and pins after real host restart', { timeout: 60000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  page.setDefaultTimeout(15000)
  // Playwright 1.65 treats a Promise predicate as truthy; poll awaited replies
  // in Node so a false disk read can never satisfy a restart precondition.
  const waitRead = (predicate, arg) => waitForHost(page, 15000, predicate, arg)
  async function open() {
    await fixture.openPage(page)
  }
  const evidence = fixtureEvidence('session-restart', {
    connection: { ids: ['api:getStartState', 'invoke:view:start', 'api:getConfig', 'invoke:get-config',
      'api:getConnectionState', 'invoke:get-connection-state', 'api:disconnectTab', 'send:tab:disconnect',
      'api:reconnectTab', 'send:tab:reconnect'],
      assertion: 'Startup and configuration agree. Disconnect ends the original session once, reconnect resumes the active conversation with its saved draft.' },
    retry: { ids: ['api:retryStoredConversation', 'send:session:retry-stored',
      'api:onConnectionStateChange', 'event:connection-state-changed'],
      assertion: 'Retry after a missing resume reconnects with the same conversation identity.' },
    replace: { ids: ['api:chooseNewConversation', 'send:session:choose-new', 'api:onConsoleReset', 'event:bridge:console-reset'],
      assertion: 'Choosing a fresh conversation resets its console and survives restart with the original tab number.' },
    tabs: { ids: ['api:createTab', 'invoke:tab:create', 'api:listTabSnapshot', 'invoke:tab:list-snapshot',
      'api:onTabCreated', 'event:tab:created', 'route:tab:created', 'api:onTabListChanged', 'event:tab:list-changed',
      'api:switchTab', 'send:tab:switch', 'api:onTabSwitched', 'event:tab:switched'],
      assertion: 'A second browser observes the new tab, a newer list revision and ordered selection changes consistent with the host snapshot.' },
    close: { ids: ['api:closeTab', 'send:tab:close', 'api:onTabClosed', 'event:tab:closed'],
      assertion: 'Closing a tab in one window removes only its identity from the other window and activates the remaining tab.' },
    restore: { ids: ['api:listTabs', 'invoke:tab:list', 'api:getActiveTab', 'invoke:tab:get-active',
      'api:restoreTabsState', 'invoke:tabs:restore-state', 'api:saveTabsState', 'invoke:tabs:save-state',
      'route:tab:list-changed', 'route:tab:switched'],
      assertion: 'After host restart both tab identities, labels, selected tab and persisted pin match the original session' },
    forget: { ids: ['api:removeSavedSession', 'invoke:session:remove-saved'],
      assertion: 'Forgetting one closed conversation survives a host restart and leaves the other tab intact.' },
    history: { ids: ['api:getSavedSessions', 'invoke:session:get-saved', 'api:resumeSession', 'invoke:session:resume',
      'forward:packages/browser-client/src/tab-open.ts#channel'],
      assertion: 'Closed conversation retains its exact title across host restart and reopens from browser history' },
  })
  async function observe() {
    const view = await browser.newPage()
    view.setDefaultTimeout(8000)
    await fixture.openPage(view)
    await view.evaluate(() => {
      const b = window.kaminBridge
      const changes = window.changes = { created: [], closed: [], switched: [], lists: [] }
      b.onTabCreated(tab => changes.created.push(tab.id))
      b.onTabClosed(id => changes.closed.push(id))
      b.onTabSwitched((id, seq) => changes.switched.push({ id, seq }))
      b.onTabListChanged((tabs, rev) => changes.lists.push({ ids: tabs.map(t => t.id), rev }))
    })
    return view
  }
  await open()
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  await waitRead(async () => !!(await window.kaminBridge.listTabs())[0]?.conversationId)
  const first = (await page.evaluate(() => window.kaminBridge.listTabs()))[0]
  fixture.send(first.conversationId, { type: 'session:title', title: 'pwd в файл' })
  const strip = page.getByRole('tablist', { name: 'Open sessions', exact: true })
  await strip.getByRole('tab', { name: /pwd в файл/ }).waitFor()
  // While a chat opens the page keeps every key for it, until the person presses a tab.
  await strip.locator('[data-tab-id]').click()
  await strip.getByRole('button', { name: 'Pin tab', exact: true }).press('Enter')
  await waitRead(async id => (await window.kaminBridge.restoreTabsState()).some(t => t.id === id && t.pinned), first.id)
  const peer = await observe()
  const baseline = await peer.evaluate(() => window.kaminBridge.listTabSnapshot())
  assert.deepEqual(baseline.tabs.map(t => t.id), [first.id])
  await page.getByRole('button', { name: 'New session', exact: true }).click()
  await waitRead(async () => { const tabs = await window.kaminBridge.listTabs(); return tabs.length === 2 && !!tabs[1].conversationId })
  await strip.locator(`[data-tab-id="${first.id}"]`).press('Enter')
  await waitRead(async id => { const tabs = await window.kaminBridge.restoreTabsState(); return tabs.some(t => t.id === id && t.pinned) && tabs.length === 2 }, first.id)
  await waitRead(async id => await window.kaminBridge.getActiveTab() === id, first.id)
  const before = await page.evaluate(() => window.kaminBridge.listTabs())
  assert.equal(before.length, 2)
  await evidence.prove('tabs', async () => {
    const second = before[1].id
    await peer.waitForFunction(([a, b]) => window.changes.created.includes(b) &&
      window.changes.lists.some(list => list.ids.includes(b)) &&
      window.changes.switched.some(row => row.id === b) && window.changes.switched.at(-1)?.id === a, [first.id, second])
    const { changes, snapshot } = await peer.evaluate(async () => ({
      changes: window.changes, snapshot: await window.kaminBridge.listTabSnapshot(),
    }))
    assert.deepEqual(changes.created, [second])
    const selected = changes.switched.find(row => row.id === second)
    assert.ok(changes.switched.at(-1).seq > selected.seq)
    const list = changes.lists.find(row => row.ids.includes(second))
    assert.ok(list.rev > baseline.revision && snapshot.revision >= list.rev)
    assert.deepEqual(snapshot.tabs.map(t => t.id), before.map(t => t.id))
    assert.deepEqual(list.ids, before.map(t => t.id))
    assert.equal(await peer.evaluate(() => window.kaminBridge.getActiveTab()), first.id)
  })
  await peer.close()
  assert.equal((await page.evaluate(() => window.kaminBridge.restoreTabsState())).find(t => t.id === first.id)?.pinned, true)
  await fixture.restart()
  await open()
  await waitRead(async () => (await window.kaminBridge.listTabs()).length === 2)
  await evidence.prove('restore', async () => {
    const restored = await page.evaluate(() => window.kaminBridge.listTabs())
    assert.deepEqual(restored.map(t => [t.id, t.conversationId, t.sessionTitle, t.label]), before.map(t => [t.id, t.conversationId, t.sessionTitle, t.label]))
    assert.equal(await page.evaluate(() => window.kaminBridge.getActiveTab()), first.id)
    assert.equal((await page.evaluate(() => window.kaminBridge.restoreTabsState())).find(t => t.id === first.id)?.pinned, true)
  })
  await strip.locator(`[data-tab-id="${first.id}"]`).getByRole('button', { name: 'Unpin tab', exact: true }).waitFor()
  await strip.getByRole('tab', { name: /pwd в файл/ }).waitFor()
  assert.equal(await strip.locator('.sleeping').count(), 0)
  await page.reload()
  await strip.getByRole('tab', { name: /pwd в файл/ }).waitFor()
  assert.equal(await page.evaluate(() => window.kaminBridge.getActiveTab()), first.id)
  const watcher = await observe()
  await strip.locator(`[data-tab-id="${first.id}"]`).getByRole('button', { name: 'Disconnect (the pinned tab stays)', exact: true }).press('Space')
  await waitRead(async () => (await window.kaminBridge.listTabs()).length === 1)
  await evidence.prove('close', async () => {
    await watcher.waitForFunction(id => window.changes.closed.includes(id), first.id)
    const snapshot = await watcher.evaluate(() => window.kaminBridge.listTabSnapshot())
    assert.deepEqual(snapshot.tabs.map(t => t.id), [before[1].id])
    assert.equal(await watcher.evaluate(() => window.kaminBridge.getActiveTab()), before[1].id)
  })
  await watcher.close()
  await fixture.wait(frame => frame.type === 'session:resume' && frame.conversationId === before[1].conversationId)
  await fixture.restart()
  await open()
  await waitRead(async () => (await window.kaminBridge.listTabs()).length === 1)
  await evidence.prove('history', async () => {
    assert.equal((await page.evaluate(() => window.kaminBridge.getSavedSessions())).find(s => s.conversationId === first.conversationId).label, 'pwd в файл')
    // Reopen via the actual history action, which omits sessionLabel in its IPC.
    await page.locator('.ws-project-header[aria-expanded="false"]').click()
    await page.locator('.ws-saved').filter({ hasText: 'pwd в файл' }).click()
    await waitRead(async cid => (await window.kaminBridge.listTabs()).filter(tab => tab.conversationId === cid).length === 1, first.conversationId)
    const existing = await page.evaluate(async conversationId => {
      const bridge = window.kaminBridge
      const holder = (await bridge.listTabs()).find(t => t.conversationId === conversationId)
      const result = await bridge.resumeSession({ ...await bridge.getConfig(), tabId: 'requested-duplicate', conversationId })
      return [holder.id, result, (await bridge.listTabs()).length]
    }, first.conversationId)
    assert.equal(existing[0], existing[1])
    assert.equal(existing[2], 2)
    await strip.getByRole('tab', { name: /pwd в файл/ }).waitFor()
  })
  const resumed = (await page.evaluate(() => window.kaminBridge.listTabs())).find(t => t.conversationId === first.conversationId)
  await fixture.waitForPeer(first.conversationId)
  await page.evaluate(id => {
    window.missing = 0
    window.resets = []
    window.kaminBridge.onConnectionStateChange((tab, state) => {
      if (tab === id && state.resumeNotFound) window.missing++
    })
    window.kaminBridge.onConsoleReset(tab => window.resets.push(tab))
  }, resumed.id)
  await evidence.prove('retry', async () => {
    fixture.send(first.conversationId, { type: 'session:resume-not-found' })
    await page.waitForFunction(() => window.missing > 0)
    const start = fixture.receivedFrames().length
    await page.evaluate(id => window.kaminBridge.retryStoredConversation(id), resumed.id)
    await fixture.wait((frame, i) => i >= start && frame.type === 'session:resume' && frame.conversationId === first.conversationId)
    await fixture.waitForPeer(first.conversationId)
  })
  await evidence.prove('replace', async () => {
    const missing = await page.evaluate(() => window.missing)
    fixture.send(first.conversationId, { type: 'session:resume-not-found' })
    await page.waitForFunction(n => window.missing > n, missing)
    await page.evaluate(id => window.kaminBridge.chooseNewConversation(id), resumed.id)
    await page.waitForFunction(id => window.resets.includes(id), resumed.id)
    await waitRead(async old => (await window.kaminBridge.listTabs()).some(t =>
      t.id === old.id && !!t.conversationId && t.conversationId !== old.conversationId), resumed)
    const lookup = () => page.evaluate(async id => (await window.kaminBridge.listTabs()).find(t => t.id === id), resumed.id)
    const next = await lookup()
    assert.equal(next.label, resumed.label)
    await fixture.restart(true)
    await open()
    const restored = await lookup()
    assert.equal(restored.conversationId, next.conversationId)
    assert.equal(restored.label, resumed.label)
  })
  await evidence.prove('connection', async () => {
    const info = await page.evaluate(async () => {
      const bridge = window.kaminBridge
      const start = await bridge.getStartState()
      const config = await bridge.getConfig()
      const tab = start.tabs.find(t => t.id === start.activeTabId)
      return { tab, same: start.config.cwd === config.cwd && start.config.serverUrl === config.serverUrl }
    })
    assert.equal(info.same, true)
    assert.equal(info.tab.id, resumed.id)
    const { id, conversationId } = info.tab
    const connected = async cid => {
      const state = await window.kaminBridge.getConnectionState()
      return state.status === 'connected' && state.sessionId === cid
    }
    await waitRead(connected, conversationId)
    await page.locator('#prompt-input').fill('Черновик после подключения')
    await waitRead(async id => (await window.kaminBridge.invoke('workspace:draft:get', id)).value.text === 'Черновик после подключения', id)
    const start = fixture.receivedFrames().length
    await page.evaluate(id => window.kaminBridge.disconnectTab(id), id)
    await fixture.wait((frame, i) => i >= start && frame.type === 'session:end' && frame.handoff)
    fixture.send(conversationId, { type: 'session:handoff', sessionId: conversationId, transferable: [] })
    await waitRead(async () => (await window.kaminBridge.getConnectionState()).status === 'disconnected')
    await page.evaluate(id => window.kaminBridge.reconnectTab(id), id)
    await fixture.wait((frame, i) => i >= start && frame.type === 'session:resume' && frame.conversationId === conversationId)
    await waitRead(connected, conversationId)
    assert.equal(fixture.receivedFrames().slice(start).filter(frame => frame.type === 'session:end').length, 1)
    assert.equal(await page.evaluate(() => window.kaminBridge.getActiveTab()), id)
    assert.equal(await page.locator('#prompt-input').inputValue(), 'Черновик после подключения')
  })
  await evidence.prove('forget', async () => {
    const { id, conversationId } = before[1]
    const saved = () => page.evaluate(async cid =>
      (await window.kaminBridge.getSavedSessions()).some(s => s.conversationId === cid), conversationId)
    await page.evaluate(id => window.kaminBridge.closeTab(id), id)
    await waitRead(async cid => (await window.kaminBridge.getSavedSessions()).some(s => s.conversationId === cid), conversationId)
    await page.evaluate(cid => window.kaminBridge.removeSavedSession(cid), conversationId)
    assert.equal(await saved(), false)
    await fixture.restart()
    await open()
    assert.equal(await saved(), false)
    assert.deepEqual(await page.evaluate(async () => (await window.kaminBridge.listTabs()).map(t => t.id)), [resumed.id])
  })
  assert.equal(await page.evaluate(() => localStorage.length), 0)
  assert.equal(await page.evaluate(() => sessionStorage.getItem('workspace-sessions')), null)
  await writeFixture(t, browser, 'session-restart', { kind: 'partial-session-restart-execution', checks: evidence.finish() })
})
