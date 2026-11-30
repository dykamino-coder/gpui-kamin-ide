#!/usr/bin/env node
// Fake Agent Client Protocol (ACP v1) agent for Bridge tests: newline-framed
// JSON-RPC 2.0 on stdio, no network, no account. Not any real agent's
// behaviour — only the protocol and the failure shapes a client must survive.
//
// Prompt text (first text block) selects the turn:
//   (anything)         thought, plan, a tool call, then "echo: <text>"; end_turn
//   permission         tool call + session/request_permission; tool completes on
//                      an allow option, fails on reject; cancelled → stopReason cancelled
//   slow               a chunk every 20 ms until session/cancel → stopReason cancelled
//   hang               nothing at all, cancel ignored
//   stream <n> [size]  n agent_message_chunk updates of `size` chars, then end_turn
//   torn               one frame torn across writes, two frames in one write, a
//                      non-JSON stdout line, stderr noise; then "torn ok"
//   crash              half a frame on stdout, then exit 3
//   exit               the agent quits on its own at once (exit 5)
//   bigline <n>        one update line with an n-char text, then stays silent (EOF ignored)
//   fs                 asks the client fs/read_text_file and reports the error code
//
// Knobs: FAKE_ACP_LOAD=0 (no loadSession capability), FAKE_ACP_AUTH=1 (session/new
// answers -32000 until never), FAKE_ACP_PROTOCOL=<n> (answer that version),
// FAKE_ACP_HANG_INIT=1 (never answer initialize), FAKE_ACP_EXIT_AT_START=<code>
// (stderr line + exit), FAKE_ACP_PID_FILE=<path> (write own pid, and the pid
// of a sleeping grandchild when FAKE_ACP_GRANDCHILD=1).
import { spawn } from 'node:child_process'
import fs from 'node:fs'

const env = process.env
if (env.FAKE_ACP_EXIT_AT_START) {
  process.stderr.write('fake-acp: refusing to start\n')
  process.exit(Number(env.FAKE_ACP_EXIT_AT_START))
}
if (env.FAKE_ACP_PID_FILE) {
  const pids = [process.pid]
  if (env.FAKE_ACP_GRANDCHILD === '1') {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    pids.push(child.pid)
  }
  fs.writeFileSync(env.FAKE_ACP_PID_FILE, pids.join('\n'))
}
process.stderr.write('fake-acp: log line before any frame\n')

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const update = (sessionId, body) => send({ method: 'session/update', params: { sessionId, update: body } })
const text = (t) => ({ type: 'text', text: t })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const sessions = new Map() // id → [{ role, text }]
const cancelled = new Set()
const pendingClient = new Map() // our request id → resolve
let nextClientId = 1000
let nextSession = 1
let stubborn = env.FAKE_ACP_HANG_INIT === '1'

function ask(method, params) {
  const id = nextClientId++
  send({ id, method, params })
  return new Promise((resolve) => pendingClient.set(id, resolve))
}

async function turn(sessionId, prompt) {
  const input = prompt.find((block) => block.type === 'text')?.text ?? ''
  const history = sessions.get(sessionId)
  history.push({ role: 'user', text: input })
  cancelled.delete(sessionId)
  const [word, a, b] = input.split(' ')
  if (word === 'hang') {
    stubborn = true
    return new Promise(() => {})
  }
  if (word === 'slow') {
    for (let i = 0; !cancelled.has(sessionId); i++) {
      update(sessionId, { sessionUpdate: 'agent_message_chunk', content: text(`tick ${i} `) })
      await sleep(20)
    }
    return 'cancelled'
  }
  if (word === 'stream') {
    const chunk = 'x'.repeat(Number(b ?? 16))
    for (let i = 0; i < Number(a); i++) {
      const ok = process.stdout.write(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: text(chunk) } },
        }) + '\n',
      )
      if (!ok) await new Promise((resolve) => process.stdout.once('drain', resolve))
    }
    return 'end_turn'
  }
  if (word === 'torn') {
    const frame = JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: text('héllo ') } },
    })
    const bytes = Buffer.from(frame + '\n')
    const cut = bytes.indexOf(Buffer.from('é')) + 1 // inside the two-byte é
    process.stdout.write(bytes.subarray(0, cut))
    await sleep(30)
    process.stdout.write(bytes.subarray(cut))
    process.stderr.write('fake-acp: {"not":"a frame"}\n')
    process.stdout.write('this is not json\n')
    const glued = ['wor', 'ld'].map((t) =>
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: text(t) } },
      }),
    )
    process.stdout.write(glued.join('\n') + '\n\n')
    update(sessionId, { sessionUpdate: 'agent_message_chunk', content: text(' torn ok') })
    return 'end_turn'
  }
  if (word === 'exit') process.exit(5)
  if (word === 'bigline') {
    stubborn = true
    const head = `{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"${sessionId}","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"`
    process.stdout.write(head + 'z'.repeat(Number(a)) + '"}}}}\n')
    return new Promise(() => {})
  }
  if (word === 'crash') {
    process.stdout.write('{"jsonrpc":"2.0","method":"session/upd', () => process.exit(3))
    return new Promise(() => {})
  }
  if (word === 'fs') {
    const reply = await ask('fs/read_text_file', { sessionId, path: '/etc/hostname' })
    const code = reply.error ? reply.error.code : 'none'
    update(sessionId, { sessionUpdate: 'agent_message_chunk', content: text(`fs error ${code}`) })
    return 'end_turn'
  }
  if (word === 'permission') {
    const toolCallId = 'call_perm'
    update(sessionId, { sessionUpdate: 'tool_call', toolCallId, title: 'Write file', kind: 'edit', status: 'pending' })
    const reply = await ask('session/request_permission', {
      sessionId,
      toolCall: { toolCallId },
      options: [
        { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'deny', name: 'Reject', kind: 'reject_once' },
      ],
    })
    const outcome = reply.result?.outcome
    if (outcome?.outcome === 'cancelled' || cancelled.has(sessionId)) {
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' })
      return 'cancelled'
    }
    const allowed = outcome?.optionId === 'allow'
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: allowed ? 'completed' : 'failed' })
    update(sessionId, { sessionUpdate: 'agent_message_chunk', content: text(allowed ? 'wrote' : 'refused') })
    return 'end_turn'
  }
  update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: text('thinking') })
  update(sessionId, {
    sessionUpdate: 'plan',
    entries: [{ content: 'answer', priority: 'high', status: 'in_progress' }],
  })
  update(sessionId, {
    sessionUpdate: 'tool_call',
    toolCallId: 'call_1',
    title: 'Read notes',
    kind: 'read',
    status: 'pending',
    rawInput: { path: 'notes.txt' },
  })
  update(sessionId, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call_1',
    status: 'completed',
    content: [{ type: 'content', content: text('notes') }],
  })
  update(sessionId, { sessionUpdate: 'usage_update', used: 10, size: 100 })
  update(sessionId, { sessionUpdate: 'future_kind', anything: 1 })
  update(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: text(`echo: ${input}`) })
  history.push({ role: 'agent', text: `echo: ${input}` })
  return 'end_turn'
}

async function handle(message) {
  const { id, method, params } = message
  switch (method) {
    case 'initialize':
      if (env.FAKE_ACP_HANG_INIT === '1') return
      send({
        id,
        result: {
          protocolVersion: Number(env.FAKE_ACP_PROTOCOL ?? 1),
          agentCapabilities: {
            loadSession: env.FAKE_ACP_LOAD !== '0',
            promptCapabilities: { image: true, audio: false, embeddedContext: true },
            mcpCapabilities: { http: true, sse: false },
          },
          agentInfo: { name: 'fake-acp-agent', version: '0.0.1' },
          authMethods: [{ id: 'fake-login', name: 'Fake login', description: null }],
          seenClientCapabilities: params.clientCapabilities,
        },
      })
      return
    case 'session/new': {
      if (env.FAKE_ACP_AUTH === '1') {
        send({ id, error: { code: -32000, message: 'Authentication required' } })
        return
      }
      const sessionId = `sess_${nextSession++}`
      sessions.set(sessionId, [])
      send({ id, result: { sessionId } })
      return
    }
    case 'session/load': {
      if (env.FAKE_ACP_LOAD === '0') {
        send({ id, error: { code: -32601, message: 'Method not found' } })
        return
      }
      const history = sessions.get(params.sessionId) ?? [
        { role: 'user', text: 'earlier question' },
        { role: 'agent', text: 'earlier answer' },
      ]
      sessions.set(params.sessionId, history)
      for (const entry of history) {
        update(params.sessionId, {
          sessionUpdate: entry.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk',
          content: text(entry.text),
        })
      }
      send({ id, result: {} })
      return
    }
    case 'session/prompt': {
      if (!sessions.has(params.sessionId)) {
        send({ id, error: { code: -32002, message: 'Session not found' } })
        return
      }
      const stopReason = await turn(params.sessionId, params.prompt)
      send({ id, result: { stopReason } })
      return
    }
    case 'session/cancel':
      cancelled.add(params.sessionId)
      return
    default:
      if (id !== undefined) send({ id, error: { code: -32601, message: `Method not found: ${method}` } })
  }
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let newline
  while ((newline = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, newline)
    buffer = buffer.slice(newline + 1)
    if (!line.trim()) continue
    const message = JSON.parse(line)
    if (message.jsonrpc !== '2.0') {
      process.stderr.write('fake-acp: frame without jsonrpc 2.0\n')
      process.exit(4)
    }
    if (message.method === undefined && pendingClient.has(message.id)) {
      const resolve = pendingClient.get(message.id)
      pendingClient.delete(message.id)
      resolve(message)
      continue
    }
    void handle(message)
  }
})
// A hung agent ignores EOF too: only a kill ends it.
process.stdin.on('end', () => (stubborn ? setInterval(() => {}, 1_000) : process.exit(0)))
