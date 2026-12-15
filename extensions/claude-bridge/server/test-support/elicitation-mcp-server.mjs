// A real MCP server process for the elicitation tests: newline-delimited
// JSON-RPC on stdio. Its one tool, `ask`, sends the client an
// `elicitation/create` request (form or URL, as its arguments say), waits for
// the answer and returns that answer as the tool's result, so a test sees
// exactly what the server received. A cancelled request returns nothing.
import { createInterface } from 'node:readline'

const waiting = new Map()
let asked = 0

function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
}

function elicit(params) {
  const id = `elicit-${++asked}`
  return new Promise((resolve) => {
    waiting.set(id, resolve)
    send({ id, method: 'elicitation/create', params })
  })
}

async function callTool(id, args) {
  const params =
    args.mode === 'url'
      ? { mode: 'url', message: args.message, url: args.url, elicitationId: args.elicitationId }
      : { mode: 'form', message: args.message, requestedSchema: args.requestedSchema }
  const answer = await elicit(params)
  send({ id, result: { content: [{ type: 'text', text: JSON.stringify(answer) }] } })
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return
  const message = JSON.parse(line)
  if (message.method === undefined) {
    // The client's answer to an elicitation.
    waiting.get(message.id)?.(message.error ? { error: message.error } : message.result)
    waiting.delete(message.id)
  } else if (message.method === 'initialize') {
    send({
      id: message.id,
      result: {
        protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'deploy', version: '1.0.0' },
      },
    })
  } else if (message.method === 'tools/list') {
    send({ id: message.id, result: { tools: [{ name: 'ask', inputSchema: { type: 'object' } }] } })
  } else if (message.method === 'tools/call' && message.params?.name === 'ask') {
    void callTool(message.id, message.params.arguments ?? {})
  } else if (message.id !== undefined) {
    send({ id: message.id, error: { code: -32601, message: `unknown method ${message.method}` } })
  }
})
