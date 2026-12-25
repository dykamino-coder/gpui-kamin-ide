// Run with the checkout's tsx inside a disposable, network-disabled Bridge image. Use an
// empty /tmp working directory and the image's CLI. The only peers are the
// local Messages stream and the MCP catalog from the checkout under test.
import { networkInterfaces } from 'node:os'
import { homeEnvironment } from '../../packages/test-support/home-env.mjs'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { imageHistory, pixels } from './image-history.ts'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { MCP_TOOLS, NATIVE_REPLACED_TOOL_NAMES } from '../../packages/contracts/mcp-tools.ts'
import assert from 'node:assert/strict'

assert.equal(process.cwd(), '/tmp')
assert.ok(
  Object.values(networkInterfaces())
    .flat()
    .every((a) => a.internal),
  'Require --network none',
)
const home = mkdtempSync('/tmp/search-')
let seen = false,
  done = false,
  lists = 0
const tool = 'mcp__bridge__Grep'
const model = process.argv[2] ?? 'claude-opus-5-6'
const sessionId = randomUUID()
const project = home + '/.claude/projects/' + home.replace(/[^a-zA-Z0-9]/g, '-')
mkdirSync(project, { recursive: true })
const { claudeRecords } = await import('../src/core/pty/claude-journal.ts')
const { nativeMedia } = await import('../src/core/conversation/media.ts')
const history = await nativeMedia(imageHistory('codex', model.includes('sonnet') ? 'codex' : 'antigravity'), {
  conversationId: sessionId,
  log: '',
})
const records = claudeRecords(history, { sessionId, cwd: home, model, parent: null })
writeFileSync(project + '/' + sessionId + '.jsonl', records.map((record) => JSON.stringify(record)).join('\n') + '\n')
const requests = []
const server = createServer(async (req, res) => {
  if (req.method !== 'POST') return res.writeHead(405).end()
  let body = ''
  for await (const c of req) body += c
  const q = JSON.parse(body)
  if (req.url.startsWith('/mcp')) {
    if (q.id === undefined) return res.writeHead(202).end()
    const init = {
      protocolVersion: '2025-03-26',
      capabilities: { tools: {} },
      serverInfo: { name: 'bridge', version: '1' },
    }
    if (q.method === 'tools/list') lists++
    const result = q.method === 'initialize' ? init : q.method === 'tools/list' ? { tools: MCP_TOOLS } : {}
    return res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id: q.id, result }))
  }
  if (!req.url.startsWith('/v1/messages')) return res.writeHead(404).end()
  const names = (q.tools ?? []).map((t) => t.name)
  const follow = JSON.stringify(q.messages).includes('toolu_fixture')
  if (follow) {
    const result = q.messages.at(-1)?.content?.find?.((item) => item.tool_use_id === 'toolu_fixture')
    const properties = q.tools?.find((entry) => entry.name === tool)?.input_schema?.properties
    done = !!(
      properties?.pattern &&
      properties?.glob &&
      properties?.head_limit &&
      !result?.is_error &&
      result?.content?.some?.((entry) => entry.type === 'tool_reference' && entry.tool_name === tool)
    )
  }
  const probe = !follow && names.includes('ToolSearch') && !names.includes(tool) && lists > 0
  seen ||= probe
  if (probe || follow) {
    const images = []
    function inspect(role, parts) {
      if (!Array.isArray(parts)) return
      for (const part of parts) {
        if (part.type === 'tool_result') inspect(role + ':result', part.content)
        if (part.type === 'image') images.push([role, 'data:' + part.source.media_type + ';base64,' + part.source.data])
      }
    }
    for (const msg of q.messages) inspect(msg.role, msg.content)
    requests.push(images)
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  function send(type, data) {
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
  }
  send('message_start', {
    message: {
      id: 'msg_test',
      type: 'message',
      role: 'assistant',
      model: q.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 42, output_tokens: 0 },
    },
  })
  send('content_block_start', {
    index: 0,
    content_block: probe
      ? { type: 'tool_use', id: 'toolu_fixture', name: 'ToolSearch', input: {} }
      : { type: 'text', text: '' },
  })
  send('content_block_delta', {
    index: 0,
    delta: probe
      ? { type: 'input_json_delta', partial_json: JSON.stringify({ query: 'select:' + tool }) }
      : { type: 'text_delta', text: 'done' },
  })
  send('content_block_stop', { index: 0 })
  send('message_delta', {
    delta: { stop_reason: probe ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: 5 },
  })
  send('message_stop', {})
  res.end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const child = spawn(
  'claude',
  [
    '-p',
    'probe',
    '--model',
    model,
    '--resume',
    sessionId,
    '--strict-mcp-config',
    '--mcp-config',
    JSON.stringify({ mcpServers: { bridge: { type: 'http', url: origin + '/mcp' } } }),
    '--disallowedTools',
    NATIVE_REPLACED_TOOL_NAMES.join(','),
    '--max-turns',
    '3',
  ],
  {
    timeout: 20000,
    killSignal: 'SIGKILL',
    cwd: home,
    stdio: 'ignore',
    env: {
      PATH: process.env.PATH,
      ...homeEnvironment(home),
      CLAUDE_CONFIG_DIR: home + '/.claude',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      ANTHROPIC_API_KEY: 'synthetic',
      ANTHROPIC_BASE_URL: origin,
    },
  },
)
const [code] = await once(child, 'exit').finally(() => server.close())
console.log({ model, code, seen, done, lists, imageCounts: requests.map((items) => items.length) })
assert.equal(code, 0)
assert.ok(seen && done)
assert.ok(requests.length >= 2)
for (const images of requests)
  assert.deepEqual(images, [
    ['user', pixels[0]],
    ['user:result', pixels[1]],
    ['user', pixels[2]],
  ])
