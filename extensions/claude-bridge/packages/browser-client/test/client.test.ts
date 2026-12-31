import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createBridgeClient, type AgentEngine } from '../src/index'
import { RECONNECT_BASE_MS, WIRE } from '@kamin/bridge-client/protocol'
import { event, fakeHost, options } from './fake-host'

// The first retry of the shared reconnect policy, and a little more.
const firstRetry = () => new Promise((resolve) => setTimeout(resolve, RECONNECT_BASE_MS + 100))

for (const engine of [undefined, 'claude', 'codex', 'antigravity'] satisfies (AgentEngine | undefined)[])
  test(`session creation and resume preserve the selected engine (${engine ?? 'default'})`, async () => {
    const host = fakeHost()
    const client = createBridgeClient(options(host))
    const connected = client.connect()
    host.sockets[0].open()
    await connected
    const opts = { cwd: 'site', ...(engine ? { engine } : {}) }
    for (const resume of [false, true]) {
      const pending = resume ? client.resumeSession('native-id', opts) : client.createTab(opts)
      const request = host.sockets[0].sent.filter((frame) => frame.kind === 'invoke').at(-1)
      assert.equal(request.channel, resume ? 'session:resume' : 'tab:create')
      const minted = request.args[0].tabId
      assert.match(minted, /^[A-Za-z0-9_-]{8,128}$/)
      assert.deepEqual(request.args, [{ ...opts, ...(resume ? { conversationId: 'native-id' } : {}), tabId: minted }])
      host.sockets[0].push({
        kind: 'invoke-reply',
        id: request.id,
        generation: request.generation,
        ok: true,
        result: minted ?? 'created',
      })
      assert.equal(await pending, minted ?? 'created')
    }
    client.disconnect()
  })

test('catalog, switch progress and outcome stay with the originating chat', async () => {
  const host = fakeHost()
  const client = createBridgeClient(options(host))
  const connected = client.connect()
  const socket = host.sockets[0]
  socket.open()
  await connected
  const seen: unknown[] = []
  const off = [
    client.onEngineModels((tab, data) => seen.push([tab, data.engine, data.signedOut])),
    client.onEngineSwitchProgress((tab, data) => seen.push([tab, data.step])),
    client.onSessionRestarted((tab, data) => seen.push([tab, data.engine ?? data.engineNotice])),
  ]
  for (const engine of ['claude', 'codex', 'antigravity'] as const) {
    client.requestEngineModels('one', engine)
    socket.push(event('engine-models', 'one', { engine, models: [], signedOut: engine === 'antigravity' ? 'login' : null }))
  }
  client.setModel('one', 'gpt-6.3-astra', 'codex')
  socket.push(event('engine-switch-progress', 'one', { step: 'handover' }))
  socket.push(event('session-restarted', 'two', { inPlace: true, engineNotice: 'refused' }))
  socket.push(event('session-restarted', 'one', { sessionId: 'new', engine: 'codex' }))
  off.forEach((dispose) => dispose())
  socket.push(event('session-restarted', 'one', { engine: 'claude' }))
  assert.deepEqual(seen, [
    ['one', 'claude', null], ['one', 'codex', null], ['one', 'antigravity', 'login'],
    ['one', 'handover'], ['two', 'refused'], ['one', 'codex'],
  ])
  assert.deepEqual(socket.sent.filter((f) => f.kind === 'send').map((f) => [f.channel, ...f.args]), [
    ['engine:models', 'one', 'claude'], ['engine:models', 'one', 'codex'], ['engine:models', 'one', 'antigravity'],
    ['change-model', 'one', 'gpt-6.3-astra', 'codex'],
  ])
  client.disconnect()
})

test('human phase frames keep the browser socket and its command alive until the result', async () => {
  const host = fakeHost()
  const client = createBridgeClient(options(host))
  const connected = client.connect()
  const socket = host.sockets[0]
  socket.open()
  await connected
  try {
    const created = client.createTab({ cwd: 'site' })
    const request = socket.sent.find((frame) => frame.kind === 'invoke')
    for (const waiting of [true, false]) {
      socket.push({ kind: 'invoke-human-wait', id: request.id, generation: request.generation, waiting })
      assert.equal(socket.readyState, 1, `Human phase ${waiting} must not close the socket`)
    }
    socket.push({
      kind: 'invoke-reply',
      id: request.id,
      generation: request.generation,
      ok: true,
      result: request.args[0].tabId,
    })
    assert.equal(await created, request.args[0].tabId)
  } finally {
    client.disconnect()
  }
})

test('connect, sync snapshot, typed sends and event facade use the existing frames', async () => {
  const host = fakeHost()
  const client = createBridgeClient(options(host))
  const connected = client.connect()
  host.sockets[0].open()
  await connected
  assert.equal(client.connectionState, 'connected')

  const changes: unknown[] = []
  client.onTabsChanged((tabs, active) => changes.push([tabs.map((tab) => tab.id), active]))
  const entries: unknown[] = []
  client.onJsonlEntries((tab, list) => entries.push([tab, list.length]))
  const synced = client.sync()
  // The connection's first command names the page's workspace wire.
  assert.deepEqual(host.sockets[0].sent.at(-1), { kind: 'send', channel: 'workspace:sync', args: [{ syncId: 1, waiting: [] }], wire: WIRE.workspace })
  host.sockets[0].push(event('workspace:snapshot-start', [{ id: 'tab-1' }], 'tab-1'))
  host.sockets[0].push(event('jsonl-entries', 'tab-1', [{ type: 'user' }, { type: 'assistant' }]))
  host.sockets[0].push(event('workspace:snapshot-end'))
  assert.deepEqual(await synced, { tabs: [{ id: 'tab-1' }], active: 'tab-1' })
  assert.deepEqual(entries, [['tab-1', 2]])
  assert.deepEqual(changes, [[['tab-1'], 'tab-1']])
  assert.equal(client.activeTabId(), 'tab-1')

  client.submitPrompt('tab-1', 'build a landing page')
  client.interrupt('tab-1')
  client.switchTab('tab-2')
  assert.deepEqual(host.sockets[0].sent.slice(-3), [
    { kind: 'send', channel: 'pty-submit-text', args: ['tab-1', 'build a landing page'] },
    { kind: 'send', channel: 'session:interrupt', args: ['tab-1'] },
    { kind: 'send', channel: 'tab:switch', args: ['tab-2'] },
  ])

  const created = client.createTab({ cwd: 'site' })
  const request = host.sockets[0].sent.find((frame) => frame.kind === 'invoke' && frame.channel === 'tab:create')
  assert.deepEqual(request.args, [{ cwd: 'site', tabId: request.args[0].tabId }])
  host.sockets[0].push({
    kind: 'invoke-reply',
    id: request.id,
    generation: request.generation,
    ok: true,
    result: request.args[0].tabId,
  })
  assert.equal(await created, request.args[0].tabId)
  const resumed = client.resumeSession('conversation-1', { label: 'Landing' })
  const resume = host.sockets[0].sent.find((frame) => frame.kind === 'invoke' && frame.channel === 'session:resume')
  assert.deepEqual(resume.args, [
    { conversationId: 'conversation-1', tabId: resume.args[0].tabId, sessionLabel: 'Landing' },
  ])
  host.sockets[0].push({
    kind: 'invoke-reply',
    id: resume.id,
    generation: resume.generation,
    ok: false,
    error: 'Unknown conversation',
  })
  await assert.rejects(resumed, /Unknown conversation/)
  client.disconnect()
  assert.equal(client.connectionState, 'closed')
  assert.throws(() => client.submitPrompt('tab-1', 'late'), /disconnected/)
})

test('targets the tab that owns each prompt, including dismissals without content', async () => {
  const host = fakeHost()
  const client = createBridgeClient(options(host))
  const connected = client.connect()
  const socket = host.sockets[0]
  socket.open()
  await connected
  client.respondPermission('same', 'allow_once', 'a')
  client.answerQuestion('same', 'done', 'b')
  client.respondElicitation('same', 'dismiss', undefined, 'a')
  client.respondElicitation('same', 'accept', { response: 'yes' }, 'b')
  assert.deepEqual(socket.sent.filter(frame => frame.kind === 'send').map(frame => [frame.channel, ...frame.args]), [
    ['permission-response', 'same', 'allow_once', 'a'],
    ['ask-user-response', 'same', 'done', 'b'],
    ['elicitation-response', 'same', 'dismiss', null, 'a'],
    ['elicitation-response', 'same', 'accept', { response: 'yes' }, 'b'],
  ])
  client.disconnect()
})

test('chat controls, prompts, subagents and monitors map onto the host channels', async () => {
  const host = fakeHost()
  const client = createBridgeClient(options(host))
  const connected = client.connect()
  host.sockets[0].open()
  await connected
  const socket = host.sockets[0]
  const seen: unknown[] = []
  client.onMessageDisplay((tab, id, text) => seen.push(['display', tab, id, text]))
  client.onStreamingDelta((tab, delta) => seen.push(['delta', tab, delta.appendText]))
  client.onActivity((tab, activity) => seen.push(['activity', tab, activity.isWorking]))
  client.onUsage((tab, usage) => seen.push(['usage', tab, usage.model]))
  client.onPermissionRequest((tab, request) => {
    seen.push(['permission', tab, request.toolName])
    client.respondPermission(request.requestId, 'allow_once')
  })
  client.onQuestion((tab, question) => {
    seen.push(['question', tab, question.options])
    client.answerQuestion(question.requestId, 'beta')
  })
  client.onElicitation((tab, request) => {
    seen.push(['elicitation', tab, request.message])
    client.respondElicitation(request.requestId, 'accept', { response: 'ok' })
  })
  client.onSubagentEntries((batch) =>
    seen.push(['subagent', batch.tab, batch.agentName, batch.agentId, batch.entries.length]),
  )
  const monitorEvents: unknown[] = []
  const stopMonitors = client.monitors.onEvent((event) => monitorEvents.push(event.type))

  socket.push(event('jsonl-display', 'tab-1', 'row-1', 'visible text'))
  socket.push(event('streaming-delta', 'tab-1', { msgId: 'm', blockIdx: 0, appendText: 'Hel', kind: 'text' }))
  socket.push(event('session:activity', 'tab-1', { rawTitle: '', isWorking: true }))
  socket.push(event('session:usage', 'tab-1', { windows: [], contextPercent: 5, model: 'claude-haiku-5-5' }))
  socket.push(event('permission-request', 'tab-1', { requestId: 'p1', toolName: 'Bash', input: {}, category: 'shell' }))
  socket.push(event('ask-user-question', 'tab-1', { requestId: 'q1', question: 'Pick', options: ['alpha', 'beta'] }))
  socket.push(event('elicitation-request', 'tab-1', { requestId: 'e1', toolName: 'mcp', message: 'Confirm?' }))
  socket.push(event('jsonl-subagent-entries', 'tab-1', 'general-purpose', [{ type: 'assistant' }], 'agent-1'))
  socket.push(
    event('monitor:started', {
      id: 'tab-1/p@m/tick',
      tabId: 'tab-1',
      pluginId: 'p@m',
      pluginName: 'p',
      monitorName: 'tick',
      description: '',
      command: 'echo',
    }),
  )
  socket.push(event('monitor:output', { id: 'tab-1/p@m/tick', entry: { ts: 1, stream: 'stdout', text: 'tick 1' } }))
  socket.push(event('monitor:status', { id: 'tab-1/p@m/tick', status: 'exited', exitCode: 0 }))
  socket.push(event('monitor:stopped', { id: 'tab-1/p@m/tick' }))
  socket.push(event('monitor:error', { tabId: 'tab-1', pluginId: 'p@m', monitorName: 'bad', error: 'refused' }))
  stopMonitors()
  socket.push(event('monitor:stopped', { id: 'late' }))
  assert.deepEqual(seen, [
    ['display', 'tab-1', 'row-1', 'visible text'],
    ['delta', 'tab-1', 'Hel'],
    ['activity', 'tab-1', true],
    ['usage', 'tab-1', 'claude-haiku-5-5'],
    ['permission', 'tab-1', 'Bash'],
    ['question', 'tab-1', ['alpha', 'beta']],
    ['elicitation', 'tab-1', 'Confirm?'],
    ['subagent', 'tab-1', 'general-purpose', 'agent-1', 1],
  ])
  assert.deepEqual(monitorEvents, ['started', 'output', 'status', 'stopped', 'error'])

  client.setModel('tab-1', 'haiku')
  client.setEffort('tab-1', 'low')
  client.setToolPermissionMode('tab-1', 'ask')
  client.selectSubagent('tab-1', 'agent-1')
  client.selectSubagent('tab-1', null)
  const sends = socket.sent.filter((frame) => frame.kind === 'send').map((frame) => [frame.channel, ...frame.args])
  assert.deepEqual(sends, [
    ['permission-response', 'p1', 'allow_once'],
    ['ask-user-response', 'q1', 'beta'],
    ['elicitation-response', 'e1', 'accept', { response: 'ok' }],
    ['change-model', 'tab-1', 'haiku'],
    ['change-effort', 'tab-1', 'low'],
    ['change-permission-mode', 'tab-1', 'ask'],
    ['jsonl:subagent-select', 'tab-1', 'agent-1'],
    ['jsonl:subagent-select', 'tab-1', null],
  ])

  const reply = (channel: string, result: unknown) => {
    const frame = socket.sent.filter((sent) => sent.kind === 'invoke' && sent.channel === channel).at(-1)
    socket.push({ kind: 'invoke-reply', id: frame.id, generation: frame.generation, ok: true, result })
    return frame.args
  }
  const image = client.saveImage('AAAA', 'image/png')
  assert.deepEqual(reply('save-clipboard-image', '/workspace/.bridge-uploads/a/pasted-image.png'), [
    'AAAA',
    'image/png',
  ])
  assert.equal(await image, '/workspace/.bridge-uploads/a/pasted-image.png')
  const file = client.saveAttachment('BBBB', 'notes.txt')
  assert.deepEqual(reply('save-dropped-file', '/workspace/.bridge-uploads/b/notes.txt'), ['BBBB', 'notes.txt'])
  assert.equal(await file, '/workspace/.bridge-uploads/b/notes.txt')
  const made = client.files.createDirectory('assets/icons')
  const directory = { created: true, path: '/workspace/assets/icons', mtimeMs: 5 }
  assert.deepEqual(reply('file-tree:create-dir', directory), ['assets/icons'])
  assert.deepEqual(await made, directory)
  const again = client.files.createDirectory('assets/icons')
  reply('file-tree:create-dir', { ...directory, created: false })
  assert.equal((await again).created, false)
  // A host error rejects with the host's message, code first, as for rename.
  const orphan = client.files.createDirectory('missing/child')
  const refused = socket.sent.filter((sent) => sent.channel === 'file-tree:create-dir').at(-1)
  socket.push({
    kind: 'invoke-reply',
    id: refused.id,
    generation: refused.generation,
    ok: false,
    error: "ENOENT: no such file or directory, mkdir '/workspace/missing/child'",
  })
  await assert.rejects(orphan, /^Error: ENOENT: /)
  const saved = client.savedSessions()
  reply('session:get-saved', [{ conversationId: 'c1', cwd: '/workspace', label: 'Landing' }])
  assert.equal((await saved)[0].conversationId, 'c1')
  const list = client.monitors.list()
  reply('monitors:list', [{ id: 'tab-1/p@m/tick', status: 'running' }])
  assert.equal((await list)[0].status, 'running')
  const log = client.monitors.log('tab-1/p@m/tick')
  assert.deepEqual(reply('monitors:get-log', [{ ts: 1, stream: 'stdout', text: 'tick 1' }]), ['tab-1/p@m/tick'])
  assert.equal((await log)[0].text, 'tick 1')
  client.disconnect()
})

test('MCP, skills, agents, plugins and hooks map onto the host channels', async () => {
  const host = fakeHost()
  const client = createBridgeClient(options(host))
  const connected = client.connect()
  host.sockets[0].open()
  await connected
  const socket = host.sockets[0]
  // Each call is answered in order; the frame's channel and args are the contract.
  const call = async <T>(pending: Promise<T>, channel: string, args: unknown[], result: unknown): Promise<T> => {
    const frame = socket.sent.filter((sent) => sent.kind === 'invoke').at(-1)
    assert.equal(frame.channel, channel)
    assert.deepEqual(frame.args, args)
    socket.push({ kind: 'invoke-reply', id: frame.id, generation: frame.generation, ok: true, result })
    return pending
  }
  const server = { id: 's1', name: 'files', type: 'stdio', enabled: true, status: 'connected', tools: [] }
  const draft = { name: 'files', type: 'stdio' as const, command: 'node', args: ['server.js'], enabled: true }

  assert.deepEqual(await call(client.mcp.servers(), 'mcp:get-servers', [], [server]), [server])
  assert.equal(await call(client.mcp.ready(), 'mcp:status', [], true), true)
  assert.deepEqual(await call(client.mcp.addServer(draft), 'mcp:add-server', [draft], server), server)
  assert.equal(
    await call(client.mcp.updateServer('s1', { name: 'docs' }), 'mcp:update-server', ['s1', { name: 'docs' }], null),
    null,
  )
  await call(client.mcp.setServerEnabled('s1', false), 'mcp:toggle-server', ['s1', false], undefined)
  assert.deepEqual(await call(client.mcp.testServer('s1'), 'mcp:test-server', ['s1'], { ok: true, tools: ['read'] }), {
    ok: true,
    tools: ['read'],
  })
  assert.deepEqual(await call(client.mcp.oauthStatus('s1'), 'mcp:oauth-status', ['s1'], { connected: false }), {
    connected: false,
  })
  await call(client.mcp.oauthDisconnect('s1'), 'mcp:oauth-disconnect', ['s1'], { ok: true })
  await call(client.mcp.resources('s1'), 'mcp:get-resources', ['s1'], [])
  await call(client.mcp.readResource('s1', 'file:///a'), 'mcp:read-resource', ['s1', 'file:///a'], {
    ok: true,
    result: {},
  })
  await call(client.mcp.prompts('s1'), 'mcp:get-prompts', ['s1'], [])
  await call(client.mcp.getPrompt('s1', 'greet'), 'mcp:get-prompt', ['s1', 'greet'], { ok: false, error: 'no' })
  await call(client.mcp.getPrompt('s1', 'greet', { who: 'x' }), 'mcp:get-prompt', ['s1', 'greet', { who: 'x' }], {
    ok: true,
    result: {},
  })
  await call(client.mcp.registry(), 'mcp:registry-list', [], { ok: true, servers: [] })
  await call(client.mcp.removeServer('s1'), 'mcp:remove-server', ['s1'], undefined)

  assert.equal(
    (await call(client.skills.list(), 'skills:list', [], [{ name: 'deploy', source: 'project' }]))[0].name,
    'deploy',
  )
  await call(client.skills.create('Deploy', '# body'), 'skills:create', ['Deploy', '# body'], {
    name: 'deploy',
    fileName: 'SKILL.md',
    path: '/workspace/.claude/skills/deploy/SKILL.md',
  })
  assert.equal(await call(client.skills.read('/p/SKILL.md'), 'skills:read', ['/p/SKILL.md'], '# body'), '# body')
  await call(client.skills.remove('/p/SKILL.md'), 'skills:delete', ['/p/SKILL.md'], undefined)
  await call(client.agents.list(), 'agents:list', [], [])

  await call(client.plugins.installed(), 'plugins:list-installed', [], [])
  await call(client.plugins.contents('/plugins/p'), 'plugins:get-contents', ['/plugins/p'], null)
  await call(client.plugins.install('p', 'm', '/market/p'), 'plugins:install', ['p', 'm', '/market/p'], undefined)
  await call(client.plugins.uninstall('p', 'm'), 'plugins:uninstall', ['p', 'm'], undefined)
  assert.deepEqual(
    await call(client.plugins.setEnabled('p@m', true), 'plugins:set-enabled', ['p@m', true], {
      ok: true,
      restartRequired: true,
    }),
    { ok: true, restartRequired: true },
  )
  await call(client.plugins.options('p@m'), 'plugins:get-options-schema', ['p@m'], {
    schema: {},
    values: {},
    sensitiveKeys: [],
  })
  await call(client.plugins.saveOptions('p@m', { key: 'v' }), 'plugins:save-options', ['p@m', { key: 'v' }], {
    ok: true,
    restartRequired: true,
  })
  await call(client.plugins.marketplaces(), 'plugins:list-marketplaces', [], [])
  await call(client.plugins.addMarketplace('m', 'owner/repo'), 'plugins:add-marketplace', ['m', 'owner/repo'], {
    name: 'm',
  })
  await call(
    client.plugins.addMarketplace('m', 'https://git.test/r.git', { token: 't' }),
    'plugins:add-marketplace',
    ['m', 'https://git.test/r.git', { token: 't' }],
    { name: 'm' },
  )
  await call(client.plugins.updateMarketplace('m'), 'plugins:update-marketplace', ['m'], { ok: true, changed: false })
  await call(client.plugins.refreshMarketplaces(), 'plugins:refresh-all-marketplaces', [], { ok: true, results: [] })
  await call(client.plugins.browse('m'), 'plugins:browse-marketplace', ['m'], [])
  await call(client.plugins.removeMarketplace('m'), 'plugins:remove-marketplace', ['m'], undefined)

  const handler = { type: 'command', command: 'echo hi' }
  // The hook lists arrive wrapped; the facade returns the lists themselves.
  assert.deepEqual(await call(client.hooks.list(), 'hooks:list', [], { hooks: { Stop: [{ hooks: [handler] }] } }), {
    Stop: [{ hooks: [handler] }],
  })
  assert.deepEqual(await call(client.hooks.listAll(), 'hooks:list-all', [], { hooks: [] }), [])
  await call(client.hooks.listAll('/workspace/site'), 'hooks:list-all', ['/workspace/site'], { hooks: [] })
  assert.deepEqual(await call(client.hooks.library(), 'hooks:get-library', [], { templates: [{ id: 't1' }] }), [
    { id: 't1' },
  ])
  await call(client.hooks.installTemplate('t1'), 'hooks:install-template', ['t1'], { ok: true, restartRequired: true })
  await call(client.hooks.save({ event: 'Stop', handler }), 'hooks:save', [{ event: 'Stop', handler }], { ok: true })
  await call(
    client.hooks.test({ event: 'Stop', handler, mockPayload: {} }),
    'hooks:test',
    [{ event: 'Stop', handler, mockPayload: {} }],
    { ok: true, effectiveHost: 'local', result: {} },
  )
  await call(client.hooks.remove('Stop', 0, 0), 'hooks:delete', ['Stop', 0, 0], { ok: true })
  await call(client.hooks.pendingPluginApprovals(), 'hooks:list-pending-plugin-approvals', [], [])
  await call(client.hooks.pluginApproval('p@m'), 'hooks:get-plugin-approval', ['p@m'], { approved: false, hashes: [] })
  const review = { pluginId: 'p@m', hooks: [{ event: 'Stop', handler, hash: 'h1' }], approvedHashes: ['h0'] }
  await call(client.hooks.setPluginApproval('p@m', ['h1']), 'hooks:set-plugin-approval', ['p@m', ['h1']], { ok: true })
  await call(client.hooks.setPluginApproval(review, []), 'hooks:set-plugin-approval', ['p@m', [], { hooks: ['h1'], approved: ['h0'] }], { ok: false })
  await call(client.hooks.pluginApprovalUpload('p@m'), 'hooks:plugin-approval-upload', ['p@m'], { ok: true, live: true })
  await call(client.hooks.putOffReview(review), 'hooks:put-off-review', ['p@m', ['h1']], undefined)
  await call(client.sources.found(), 'sources:found', [], [{ id: 'claude', name: 'Claude Code', folder: '~/.claude' }])
  await call(client.sources.list('claude'), 'sources:list', ['claude'], { source: 'claude', items: [], unreadable: [] })
  const selection = { operation: 'bring-a', revisions: { 'skill/a': 'listed' } }
  await call(client.sources.take('claude', ['skill/a'], selection), 'sources:take', ['claude', ['skill/a'], selection], { brought: ['skill/a'], failed: [] })
  await call(client.sources.leave('claude', ['skill/a']), 'sources:leave', ['claude', ['skill/a']], undefined)

  const extensions = { version: 'v1', items: [], unreadable: [] }
  assert.deepEqual(await call(client.extensions.list(), 'extensions:list', [], extensions), extensions)
  await call(client.extensions.list({ cwd: '/workspace/site' }), 'extensions:list', [{ cwd: '/workspace/site' }], extensions)
  await call(client.extensions.check({ id: 'connector/a' }), 'extensions:check', [{ id: 'connector/a' }], extensions)
  const change = { item: null, server: { state: 'accepted' }, version: 'v2' }
  const skill = { skill: { name: 'a', text: 'Do' } }
  assert.deepEqual(await call(client.extensions.install(skill), 'extensions:install', [skill], change), change)
  await call(client.extensions.install(skill, { replace: true }), 'extensions:install', [skill, { replace: true }], change)
  for (const operation of ['update', 'enable', 'disable', 'remove'] as const)
    await call(client.extensions[operation]('skill/a'), `extensions:${operation}`, ['skill/a'], change)
  const arrived: unknown[] = []
  const repository = { git: 'https://git.example/a' }
  const installing = client.extensions.install(repository, { onProgress: (progress) => arrived.push(progress) })
  socket.push(event('extensions:progress', { of: 'plugin/other@local', percent: 1 }))
  socket.push(event('extensions:progress', { of: repository.git, percent: 40 }))
  await call(installing, 'extensions:install', [repository], change)
  socket.push(event('extensions:progress', { of: repository.git, percent: 41 }))
  assert.deepEqual(arrived, [{ done: 40, total: 100 }])
  const onOldHost = client.extensions.list()
  const { id, generation } = socket.sent.filter((sent) => sent.kind === 'invoke').at(-1)
  socket.push({ kind: 'invoke-reply', id, generation, ok: false, errorCode: 'UNSUPPORTED_CHANNEL', error: 'Unsupported workspace invoke: extensions:list' })
  await assert.rejects(onOldHost, /older than this client/)

  const seen: unknown[] = []
  const stops = [
    client.extensions.onChanged((version) => seen.push(['extensions', version])),
    client.sources.onProgress((progress) => seen.push(['source', progress.done, progress.name])),
    client.mcp.onServersChanged((servers) => seen.push(['servers', servers.length])),
    client.mcp.onActivity((tab, activity) => seen.push(['activity', tab, activity.toolName, activity.status,
      activity.status === 'failed' ? activity.result : undefined])),
    client.plugins.onMarketplaceUpdated((update) => seen.push(['marketplace', update.name, update.ok])),
    client.plugins.onBrowseProgress((progress) => seen.push(['browse', progress.done, progress.total])),
    client.plugins.onHooksAwaitingApproval((pending) =>
      seen.push(['approval', pending.pluginId, pending.hooks.length]),
    ),
  ]
  socket.push(event('extensions:changed', 'v2'))
  socket.push(event('sources:progress', { source: 'claude', done: 0, total: 1, name: 'a' }))
  socket.push(event('mcp-servers-changed', [server]))
  const callInfo = { requestId: 'r1', toolName: 'Bash', input: {} }
  socket.push(event('mcp-activity', 'tab-1', { ...callInfo, timestamp: 1, status: 'pending' }))
  socket.push(event('mcp-activity', 'tab-1', { ...callInfo, timestamp: 2, status: 'failed', result: 'timed out' }))
  socket.push(event('marketplaces:updated', { name: 'm', ok: true }))
  socket.push(event('plugins:browse-progress', { marketplace: 'm', done: 1, total: 4, current: 'p' }))
  socket.push(event('plugin-hooks:awaiting-approval', review))
  for (const stop of stops) stop()
  socket.push(event('mcp-servers-changed', []))
  assert.deepEqual(seen, [
    ['extensions', 'v2'],
    ['source', 0, 'a'],
    ['servers', 1],
    ['activity', 'tab-1', 'Bash', 'pending', undefined],
    ['activity', 'tab-1', 'Bash', 'failed', 'timed out'],
    ['marketplace', 'm', true],
    ['browse', 1, 4],
    ['approval', 'p@m', 1],
  ])
  client.disconnect()
})

test('preview state is pushed, replayed to late subscribers and survives reconnect with a fresh sync', async () => {
  const host = fakeHost()
  const client = createBridgeClient(options(host))
  const connected = client.connect()
  host.sockets[0].open()
  await connected
  const state = {
    descriptor: {
      name: 'demo',
      entry: '/preview/remotes/demo/remoteEntry.js',
      exposedModule: './Panel',
      props: {},
      type: 'global',
      revision: 1,
    },
    build: 'b1',
    available: true,
  }
  host.sockets[0].push(event('workspace:preview-state', state))
  assert.deepEqual(client.preview.state(), state)
  const seen: unknown[] = []
  client.preview.onState((value) => seen.push(value.build))
  assert.deepEqual(seen, ['b1'])

  // A pending invoke rejects on loss; the reconnect re-syncs snapshots, never replays commands.
  const pending = client.invoke('get-config')
  host.sockets[0].drop(1006)
  await assert.rejects(pending, /outcome may be unknown/)
  assert.equal(client.connectionState, 'offline')
  await firstRetry()
  host.sockets[1].open()
  assert.equal(host.sockets[1].sent.filter((frame) => frame.kind === 'invoke').length, 0)
  assert.deepEqual(
    host.sockets[1].sent.filter((frame) => frame.kind === 'send'),
    [{ kind: 'send', channel: 'workspace:sync', args: [{ syncId: 1, waiting: [] }], wire: WIRE.workspace }],
  )
  host.sockets[1].push(event('workspace:preview-state', { ...state, build: 'b2' }))
  assert.deepEqual(seen, ['b1', 'b2'])
  client.disconnect()
})

test('sign-in loss rejects connect waiters and the next connect opens a new socket', async () => {
  const host = fakeHost()
  const client = createBridgeClient(options(host))
  const first = client.connect()
  host.sockets[0].drop(4001)
  await assert.rejects(first, /sign-in required/)
  assert.equal(client.connectionState, 'authentication-required')
  const second = client.connect()
  assert.equal(host.sockets.length, 2)
  host.sockets[1].open()
  await second
  client.disconnect()
})

test('a host that accepts the upgrade and closes with 4001 ends the reconnect loop', async () => {
  const host = fakeHost()
  const client = createBridgeClient(options(host))
  const states: string[] = []
  client.onConnectionState((state) => {
    states.push(state)
  })
  const first = client.connect()
  host.sockets[0].open()
  await first
  // Host restart: the socket drops, the retry is accepted and closed with 4001.
  host.sockets[0].drop(1006)
  await firstRetry()
  assert.equal(host.sockets.length, 2)
  host.sockets[1].open()
  host.sockets[1].drop(4001)
  assert.equal(client.connectionState, 'authentication-required')
  assert.deepEqual(states, ['connecting', 'connected', 'offline', 'connecting', 'connected', 'authentication-required'])
  assert.throws(() => client.send('workspace:sync'), /disconnected/)
  // Longer than the next backoff step (2 RECONNECT_BASE_MS): no further socket is opened.
  await new Promise((resolve) => setTimeout(resolve, 2 * RECONNECT_BASE_MS + 200))
  assert.equal(host.sockets.length, 2)
  assert.equal(client.connectionState, 'authentication-required')
  const again = client.connect()
  assert.equal(host.sockets.length, 3)
  host.sockets[2].open()
  await again
  client.disconnect()
})

test('createTab names the tab before asking and undoes a create that failed or answered another id', async () => {
  const host = fakeHost()
  const client = createBridgeClient(options(host))
  const connected = client.connect()
  host.sockets[0].open()
  await connected
  for (const reply of [
    { ok: false, error: 'Invoke deadline exceeded' },
    { ok: true, result: 'someone-else' },
  ]) {
    const created = client.createTab({ cwd: 'site' })
    const request = host.sockets[0].sent.filter((frame) => frame.kind === 'invoke').at(-1)
    const minted = request.args[0].tabId
    host.sockets[0].push({ kind: 'invoke-reply', id: request.id, generation: request.generation, ...reply })
    await assert.rejects(created)
    assert.deepEqual(host.sockets[0].sent.at(-1), { kind: 'send', channel: 'tab:close', args: [minted] })
  }
  client.disconnect()
})

test('a failed resume never sends cleanup to a replacement connection', async () => {
  const host = fakeHost()
  const client = createBridgeClient(options(host))
  const first = client.connect()
  host.sockets[0].open()
  await first
  const resumed = client.resumeSession('conversation')
  const request = host.sockets[0].sent.filter((frame) => frame.kind === 'invoke').at(-1)
  host.sockets[0].push({ kind: 'invoke-reply', id: request.id, generation: request.generation, ok: false, error: 'refused' })
  client.disconnect()
  const second = client.connect()
  host.sockets[1].open()
  await second
  await assert.rejects(resumed, /refused/)
  assert.equal(host.sockets[1].sent.some((frame) => frame.channel === 'tab:close'), false)
  client.disconnect()
})

test('the active tab follows the host: a switch waits for its confirmation, and closing the last tab clears it', async () => {
  const host = fakeHost()
  const client = createBridgeClient(options(host))
  const connected = client.connect()
  host.sockets[0].open()
  await connected
  try {
    const seen: unknown[] = []
    client.onTabsChanged((_tabs, active) => seen.push(active))
    host.sockets[0].push(event('workspace:snapshot-start', [{ id: 'tab-1' }, { id: 'tab-2' }], 'tab-1'))
    // The host may refuse the switch (an unknown or closed tab): until it says
    // so, the active tab is the one it confirmed.
    client.switchTab('tab-2')
    assert.equal(client.activeTabId(), 'tab-1')
    host.sockets[0].push(event('tab:switched', 'tab-2', 1, 0))
    assert.equal(client.activeTabId(), 'tab-2')
    host.sockets[0].push(event('tab:list-changed', []))
    host.sockets[0].push(event('tab:switched', null, 2, 0))
    assert.equal(client.activeTabId(), null)
    assert.equal(seen.at(-1), null)
    host.sockets[0].push(event('tab:switched', 'tab-2', 1, 0))
    assert.equal(client.activeTabId(), null)
    host.sockets[0].push(event('tab:switched', 'tab-3', 1, 1))
    host.sockets[0].push(event('tab:switched', 'tab-1', 9, 0))
    assert.equal(client.activeTabId(), 'tab-3')
  } finally {
    client.disconnect()
  }
})