import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inspectRecall } from './neighbours.mjs'

const params = { tab: 'reader', source: 'writer', marker: 'lookup', expected: 'value-123', nonce: 'request' }
const chat = () => [
  { type: 'user', message: { content: 'lookup request' } },
  { type: 'assistant', message: { content: [{ type: 'tool_use', id: 's', name: 'mcp_bridge_project_session_search', input: { query: 'lookup' } }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 's', content: 'writer' }] } },
  { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'r', name: 'mcp__user-tools__project_session_read', input: { session_id: 'writer' } }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r', content: [{ type: 'text', text: 'value-123' }] }] } },
  { type: 'assistant', message: { content: 'value-123 request:ok' } },
]

test('cross-chat recall requires matched history calls and an independent answer', t => {
  const original = globalThis.window
  t.after(() => { if (original === undefined) delete globalThis.window; else globalThis.window = original })
  function verify(change) {
    const rows = chat()
    change?.(rows)
    globalThis.window = { __jsonlEntries: { reader: rows } }
    return inspectRecall(params)
  }
  assert.equal(verify(), 'PASS')
  assert.equal(verify(rows => { rows[0].message.content += ' value-123' }), 'HISTORY_LEAK')
  assert.equal(verify(rows => { rows[2].message.content[0].is_error = true }), 'HISTORY_SEARCH')
  assert.equal(verify(rows => { rows[3].message.content[0].input.session_id = 'reader' }), 'HISTORY_READ')
  assert.equal(verify(rows => { rows[4].message.content[0].tool_use_id = 'other' }), 'HISTORY_READ')
  assert.equal(verify(rows => { rows[3].message.content[0].name = 'Read' }), 'HISTORY_UNEXPECTED_TOOL')
  assert.equal(verify(rows => { rows[5].message.content = 'wrong request:ok' }), 'HISTORY_ANSWER')
  assert.equal(verify(rows => { rows[5].isSidechain = true }), 'HISTORY_MISSING')
})
