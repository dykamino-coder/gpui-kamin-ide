import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CheckFailure, outcome, exitStatus, markdown, assertImageSource, completionReceipt, recordContract, scenarios } from './report.mjs'
import { verifySession } from './restart-persistence.mjs'
import { liveScenarios } from './scenarios.mjs'
import { complete, used, turn } from './browser.mjs'
import { spawn } from 'node:child_process'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

test('live acceptance rejects dirty runners and images from another source before execution', () => {
  const source = 'a'.repeat(40)
  const candidate = { source, sourceDirty: false, imageSource: source }
  assertImageSource(candidate)
  for (const imageSource of [undefined, 'unspecified', 'a'.repeat(8), 'b'.repeat(40)]) {
    assert.throws(() => assertImageSource({ ...candidate, imageSource }), { code: 'IMAGE_SOURCE_MISMATCH' })
  }
  for (const sourceDirty of [true, undefined]) {
    assert.throws(() => assertImageSource({ ...candidate, sourceDirty }), { code: 'RUNNER_SOURCE_DIRTY' })
  }
  assert.throws(() => assertImageSource({ ...candidate, source: '', imageSource: '' }), { code: 'IMAGE_SOURCE_MISMATCH' })
})

test('the live runner executes every declared browser scenario in order', () => {
  assert.deepEqual(Object.keys(liveScenarios({})), scenarios.slice(scenarios.indexOf('workspace-context')))
})

test('completion receipt preserves actual live outcomes and cannot invent capability or lifecycle proof', () => {
  const report = { source: 'a'.repeat(40), sourceDirty: false, imageSource: 'a'.repeat(40),
    imageId: 'b'.repeat(64), metrics: { browser: 'synthetic-browser' }, exitCode: 1,
    cleanup: ['OWN_RESOURCE_CLEANUP'],
    results: scenarios.map((name, index) => ({ name, status: ['PASS', 'FAIL', 'BLOCKED', 'XFAIL'][index % 4], reason: 'synthetic-private-text' })) }
  const receipt = completionReceipt(report)
  assert.equal(receipt.checks.length, scenarios.length)
  assert.deepEqual(receipt.checks.map(check => check.status), report.results.map(result => result.status))
  assert.ok(receipt.checks.every(check => check.id.startsWith('live:') && check.test && check.assertion))
  assert.equal(receipt.source, report.source)
  assert.equal(receipt.imageSource, report.imageSource)
  assert.equal(receipt.imageId, report.imageId)
  assert.equal(receipt.exitCode, 1)
  assert.deepEqual(receipt.cleanup, ['OWN_RESOURCE_CLEANUP'])
  assert.ok(!JSON.stringify(receipt).includes('synthetic-private-text'))
  assert.deepEqual(completionReceipt({ ...report, results: [] }).checks, [])
})

test('restart refuses a fresh auto-login, a redirect or a lost session and releases each response', async () => {
  for (const [status, authenticated, headers] of [[200, true, { 'set-cookie': 'new' }], [302, true, {}], [200, false, {}]]) {
    let disposed = false
    const request = { async get(url, options) {
      assert.equal(url, 'http://localhost/auth/session')
      assert.equal(options.maxRedirects, 0)
      return { ok: () => status === 200, json: () => ({ authenticated }), headers: () => headers,
        dispose() { disposed = true } }
    } }
    await assert.rejects(verifySession(request, 'http://localhost'), { code: 'RESTART_SESSION' })
    assert.ok(disposed)
  }
})

test('only matching completed live assertions supply lifecycle evidence', () => {
  const results = [{ name: 'restart-persistence', status: 'PASS' }, { name: 'preview-hmr', status: 'PASS' },
    { name: 'close-mid-turn', status: 'PASS' }]
  const contracts = () => completionReceipt({ metrics: {}, results }).checks.filter(c => c.id.startsWith('contract:'))
  recordContract(results[0], 'agent-preview-hmr')
  recordContract(results[1], { secret: 'private' })
  assert.deepEqual(contracts(), [])
  assert.ok(!JSON.stringify(results).includes('private'))
  recordContract(results[0], 'restart-files-settings-auth')
  recordContract(results[1], 'agent-preview-hmr')
  assert.deepEqual(contracts().map(c => c.id), ['contract:restart-files-settings-auth', 'contract:agent-preview-hmr'])
  recordContract(results[2], 'long-turn-and-reattach-metrics')
  assert.equal(contracts()[0].id, 'contract:long-turn-and-reattach-metrics')
  assert.ok(contracts().every(c => c.status === 'PASS' && c.test && c.assertion))
  results[0].status = 'FAIL'
  results[1].status = 'BLOCKED'
  results[2].status = 'FAIL'
  assert.deepEqual(contracts(), [])
})

test('detached tool and permission proof requires both successful behaviors', () => {
  const turn = outcome('close-mid-turn')
  const prompt = outcome('reopen-permission')
  const verified = () => completionReceipt({ metrics: {}, results: [turn, prompt] }).checks
    .some(c => c.id === 'contract:zero-page-tools-and-prompts')
  recordContract(prompt, 'permission-mode-replay')
  assert.equal(verified(), false)
  recordContract(turn, 'long-turn-and-reattach-metrics')
  assert.equal(verified(), true)
  prompt.status = 'FAIL'
  assert.equal(verified(), false)
  prompt.status = 'PASS'
  prompt.proof = 'permission-roundtrip'
  assert.equal(verified(), false)
})

test('host delivery requires detached settlement plus an independent two-page retry', () => {
  const turn = outcome('close-mid-turn')
  const retry = outcome('two-browser-tabs')
  const verified = () => completionReceipt({ metrics: {}, results: [turn, retry] }).checks
    .some(c => c.id === 'contract:host-message-queue')
  recordContract(turn, 'long-turn-and-reattach-metrics')
  recordContract(retry, 'two-page-submission-retry')
  assert.equal(verified(), false)
  recordContract(turn, 'detached-queue-and-reattach')
  assert.equal(verified(), true)
  retry.status = 'FAIL'
  assert.equal(verified(), false)
  retry.status = 'PASS'
  turn.status = 'FAIL'
  assert.equal(verified(), false)
})

test('ordinary tab switches cannot establish engine recall', () => {
  const result = outcome('workspace-context')
  const ids = () => completionReceipt({ metrics: {}, results: [result] }).checks.map(c => c.id)
  recordContract(result, 'tab-roundtrip')
  assert.ok(ids().includes('capability:api:onTabSwitched'))
  assert.ok(!ids().includes('capability:api:changeModel'))
  recordContract(result, 'engine-roundtrip')
  assert.ok(ids().includes('capability:api:changeModel'))
  assert.ok(!ids().includes('capability:api:changeEffort'))
  recordContract(result, 'engine-effort-roundtrip')
  for (const id of ['api:changeModel', 'api:changeEffort', 'api:onEngineModels', 'send:engine:models', 'send:change-effort'])
    assert.ok(ids().includes('capability:' + id))
  assert.equal(new Set(ids()).size, ids().length)
})

test('a saved hook alone cannot certify execution, registration and removal', () => {
  const row = { name: 'hook', status: 'PASS' }
  const ids = () => completionReceipt({ metrics: {}, results: [row] }).checks.map(c => c.id)
    .filter(id => id.startsWith('capability:'))
  recordContract(row, 'hook-saved-run')
  assert.deepEqual(ids(), [])
  recordContract(row, 'hook-local-lifecycle')
  for (const id of ['api:hooksTest', 'invoke:hooks:list-all', 'api:hooksActive', 'invoke:hooks:delete'])
    assert.ok(ids().includes('capability:' + id))
  row.status = 'FAIL'
  assert.deepEqual(ids(), [])
})

test('MCP lifecycle claims require the full live scenario including removal', () => {
  const row = { name: 'mcp', status: 'PASS' }
  const ids = () => completionReceipt({ metrics: {}, results: [row] }).checks.map(c => c.id)
    .filter(id => id.startsWith('capability:'))
  recordContract(row, 'mcp-discovery-call')
  assert.deepEqual(ids(), [])
  recordContract(row, 'mcp-call-and-lifecycle')
  for (const id of ['api:readMcpResource', 'invoke:mcp:get-prompt', 'event:mcp:test-log-cleared',
    'api:toggleMcpServer', 'api:removeMcpServer', 'event:mcp-servers-changed'])
    assert.ok(ids().includes('capability:' + id))
  row.status = 'FAIL'
  assert.deepEqual(ids(), [])
})

test('only a confirmed Codex plan cycle proves collaboration control', () => {
  for (const proof of ['permission-mode-replay', 'codex-plan-replay']) {
    const result = outcome('reopen-permission')
    recordContract(result, proof)
    const ids = completionReceipt({ metrics: {}, results: [result] }).checks.map(c => c.id)
    assert.ok(ids.includes('capability:api:changePermissionMode'))
    assert.equal(ids.includes('capability:api:changeCodexCollaboration'), proof === 'codex-plan-replay')
    assert.ok(!ids.includes('capability:api:changeClaudePermissionMode'))
  }
})

test('live settings and permission proofs are scoped to successful matching scenarios', () => {
  const pairs = [
    ['restart-persistence', 'restart-todos', 'onMcpActivity'],
    ['attachments-settings', 'attachments-images-and-clipboard', 'transferFolder'],
    ['file-tools', 'file-roundtrip', 'readFileAsBase64'],
    ['mcp', 'mcp-call-and-lifecycle', 'testMcpServer'],
    ['hook', 'hook-local-lifecycle', 'hooksGetLog'],
    ['plugin-lsp', 'lsp-document-tools-style', 'restartLspServers'],
    ['monitors', 'monitor-tab-lifecycle', 'onMonitorStopped'],
    ['workspace-shell', 'workspace-peers', 'restoreTabsState'],
    ['reopen-permission', 'permission-mode-replay', 'onPermissionResolved'],
  ]
  const results = pairs.map(([name]) => ({ name, status: 'PASS' }))
  const ids = () => completionReceipt({ metrics: {}, results }).checks.map(c => c.id)
    .filter(id => id.startsWith('capability:'))
  results.forEach((result, i) => recordContract(result, pairs[(i + 1) % pairs.length][1]))
  assert.deepEqual(ids(), [])
  results.forEach((result, i) => recordContract(result, pairs[i][1]))
  assert.equal(ids().length, new Set(ids()).size)
  for (const [, , method] of pairs) assert.ok(ids().includes('capability:api:' + method))
  for (const id of ['tool:Write', 'handler:readFile', 'tool:Edit', 'handler:globSearch', 'tool:Grep',
    'api:saveClipboardImage', 'invoke:save-clipboard-image', 'api:openImageDialog', 'invoke:open-image-dialog',
    'api:readUploadImage', 'invoke:attachment:image', 'api:saveTextAs', 'invoke:save-text-as',
    'api:writeClipboard', 'invoke:write-clipboard', 'api:readClipboard', 'invoke:read-clipboard',
    'api:listOutputStyles', 'invoke:output-styles:list', 'tool:LspDefinition', 'handler:lspReferences', 'tool:LspDiagnostics']) {
    assert.ok(ids().includes('capability:' + id))
  }
  for (const result of results) result.status = 'FAIL'
  assert.deepEqual(ids(), [])
})

test('pinning alone cannot prove the shared draft and shell contract', () => {
  const result = { name: 'workspace-shell', status: 'PASS' }
  const ids = () => completionReceipt({ metrics: {}, results: [result] }).checks
    .filter(check => check.id.startsWith('capability:')).map(check => check.id)
  recordContract(result, 'shared-draft-layout-files-catalog')
  assert.deepEqual(ids(), [])
  recordContract(result, 'tab-pin-cycle')
  assert.deepEqual(ids(), [])
  recordContract(result, 'workspace-peers')
  for (const id of ['api:invoke', 'invoke:*', 'invoke:workspace:draft:get', 'invoke:workspace:draft:update',
    'event:workspace:draft:state', 'invoke:workspace:shell:get', 'invoke:workspace:shell:update',
    'route:workspace:shell:update', 'event:workspace:shell:state']) assert.ok(ids().includes('capability:' + id))
  for (const id of ['invoke:file-tree:create-dir', 'api:fileViewerReadBinary', 'api:fileTreeRename',
    'event:file-viewer:external-change', 'forward:workspace/src/file-watches.ts#channel',
    'send:file-tree:unwatch', 'send:file-viewer:unwatch']) assert.ok(ids().includes('capability:' + id))
  for (const id of ['api:createSkill', 'invoke:skills:create', 'api:readSkill', 'invoke:skills:read',
    'api:listSkills', 'invoke:skills:list', 'api:deleteSkill', 'invoke:skills:delete',
    'api:listAgents', 'invoke:agents:list']) assert.ok(ids().includes('capability:' + id))
  for (const id of ['getTabModel', 'getConnectionState', 'getVersion', 'isVscodeAvailable', 'getCwd',
    'openToolUsage', 'onToolUsageOpen', 'getToolUsageEntries', 'getNotifications', 'setNotifications', 'pathExists'])
    assert.ok(ids().includes('capability:api:' + id))
  assert.equal(new Set(ids()).size, 71)
  const catalog = ids()
  recordContract(result, 'workspace-peers-and-agents')
  assert.deepEqual(ids().sort(), [...catalog, 'capability:api:selectSubagent', 'capability:send:jsonl:subagent-select',
    'capability:api:onJsonlSubagentEntries', 'capability:event:jsonl-subagent-entries'].sort())
  result.status = 'FAIL'
  assert.deepEqual(ids(), [])
})

test('live route checks require their own proof from the matching completed scenario', () => {
  const result = { name: 'two-browser-tabs', status: 'PASS' }
  const ids = () => completionReceipt({ metrics: {}, results: [result] }).checks.map(c => c.id)
    .filter(id => id.startsWith('capability:'))
  recordContract(result, 'terminal-query-compatibility')
  assert.deepEqual(ids(), [])
  recordContract(result, 'two-page-submission-retry')
  assert.ok(ids().includes('capability:api:submissionDraft'))
  assert.equal(new Set(ids()).size, 8)
  result.status = 'FAIL'
  assert.deepEqual(ids(), [])
})

test('terminal proof requires completed PTY assertions in a successful shutdown scenario', () => {
  const result = { name: 'disconnect-shutdown', status: 'PASS' }
  const proof = 'terminal-query-compatibility'
  const verified = () => completionReceipt({ metrics: {}, results: [result] }).checks.some(c => c.id === 'contract:' + proof)
  assert.equal(verified(), false)
  recordContract(result, proof)
  assert.equal(verified(), true)
  const ids = completionReceipt({ metrics: {}, results: [result] }).checks.map(c => c.id)
  for (const id of ['shellsList', 'onPtyData', 'disconnectTab', 'ptyKill']) assert.ok(ids.includes('capability:api:' + id))
  result.status = 'FAIL'
  assert.equal(verified(), false)
})

test('known feature gaps never hide unrelated exceptions or convert blocked prerequisites to success', () => {
  const pending = { 'file-panel': { FILE_PANEL: 'Fixture dependency is pending.' } }
  assert.equal(outcome('file-panel', new CheckFailure('FILE_PANEL'), false, pending).status, 'XFAIL')
  assert.equal(outcome('file-panel', new CheckFailure('FILE_PANEL'), true, pending).status, 'FAIL')
  assert.equal(outcome('file-panel', new CheckFailure('MODEL_TIMEOUT'), false, pending).status, 'FAIL')
  assert.equal(outcome('file-panel', new CheckFailure('FILE_PANEL')).status, 'FAIL', 'Landed features must not retain stale XFAIL allowances')
  assert.equal(outcome('file-panel').status, 'PASS')
  assert.equal(exitStatus([{ status: 'PASS' }, { status: 'XFAIL' }, { status: 'BLOCKED' }]), 2)
  assert.equal(exitStatus([{ status: 'FAIL' }, { status: 'BLOCKED' }]), 1)
})

test('exception text cannot leak into a report, and IDE exclusion keeps the owner scope reason', () => {
  const secret = 'synthetic-not-a-real-credential'
  const result = outcome('chat', new Error(`Authorization ${secret}; transcript ${secret}`))
  const report = { started: 'fixture', source: 'fixture', results: [result], metrics: {} }
  assert.ok(!JSON.stringify(report).includes(secret))
  assert.ok(!markdown(report).includes(secret))
  assert.match(markdown(report), /NOT-APPLICABLE \| KaminIDE host feature, not Bridge/)
})

test('turn wait failures identify the failed stage without leaking upstream error text', async t => {
  t.mock.method(console, 'log', () => {})
  const secret = 'synthetic-not-a-real-credential'
  for (const stage of ['entry', 'idle']) {
    let evaluations = 0
    const page = {
      async evaluate() {
        evaluations++
        if (evaluations === 1) return 'fixture-tab'
        // Also exercise loss of the page while collecting diagnostic state.
        throw new Error(secret)
      },
      async waitForFunction() { if (stage === 'entry') throw new Error(secret) },
    }
    await assert.rejects(turn(page, 'Reply acceptance-aaaaaaaa:ok'), error => {
      assert.equal(error.code, stage === 'entry' ? 'TURN_ENTRY_WAIT' : 'TURN_IDLE_WAIT')
      assert.ok(!error.message.includes(secret))
      return true
    })
  }
})

test('persistence assertions reject duplicate/missing transcript entries and incomplete tool calls', () => {
  const valid = { ids: ['user', 'tool', 'result', 'assistant'], duplicateIds: 0, users: 1, done: true, unresolved: 0,
    tools: ['mcp__bridge__Read'] }
  complete(valid, { baseline: ['user'] })
  used(valid, 'Read')
  for (const invalid of [{ duplicateIds: 1 }, { users: 2 }, { done: false }, { unresolved: 1 }]) {
    assert.throws(() => complete({ ...valid, ...invalid }, { code: 'SNAPSHOT' }), { code: 'SNAPSHOT' })
  }
  assert.throws(() => complete(valid, { baseline: ['missing'], code: 'SNAPSHOT' }), { code: 'SNAPSHOT' })
})

test('stdio fixture speaks MCP initialize and discovery over the actual process transport', async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./mcp-fixture.mjs', import.meta.url))], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  })
  const responses = []
  const closed = new Promise(resolve => child.once('close', resolve))
  const lines = readline.createInterface({ input: child.stdout })
  lines.on('line', line => responses.push(JSON.parse(line)))
  try {
    child.stdin.end([
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'acceptance://note' } },
      { jsonrpc: '2.0', id: 4, method: 'prompts/get', params: { name: 'acceptance_echo', arguments: { value: 'abc' } } },
      { jsonrpc: '2.0', id: 5, method: 'resources/read', params: { uri: 'acceptance://unknown' } },
    ].map(value => JSON.stringify(value)).join('\n') + '\n')
    assert.equal(await closed, 0)
    assert.deepEqual(responses.map(r => r.id), [1, 2, 3, 4, 5])
    assert.equal(responses[2].result.contents[0].text, 'acceptance-note-v1')
    assert.equal(responses[3].result.messages[0].content.text, 'received-abc')
    assert.equal(responses[4].error.code, -32601)
    assert.equal(responses[0].result.protocolVersion, '2024-11-05')
    assert.equal(responses[1].result.tools[0].name, 'acceptance_record')
  } finally { lines.close(); if (child.exitCode === null) child.kill() }
})
