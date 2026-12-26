import { randomUUID } from 'node:crypto'
import { complete, newTab, raw, transcript, turn } from './browser.mjs'
import { requested, switchTarget } from './engine.mjs'
import { check } from './report.mjs'

// Runs inside the viewer. Return only a fixed verdict, never tool arguments,
// transcript text or the challenge value. A quoted prompt cannot prove recall.
export function inspectRecall({ tab, source, marker, nonce, expected }) {
  const rows = window.__jsonlEntries?.[tab] ?? []
  const calls = new Map()
  let active = false, found = false, read = false
  for (const row of rows) {
    if (row.isMeta || row.isSidechain || row.agentId) continue
    const content = row.message?.content ?? []
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content
    const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('\n')
    if (row.type === 'user' && text.trim()) {
      if (text.includes(expected)) return 'HISTORY_LEAK'
      active = text.includes(nonce)
    }
    if (!active) continue
    for (const block of blocks) {
      if (row.type === 'assistant' && block.type === 'tool_use' && block.id) {
        const name = block.name?.split('__').pop()?.replace(/^mcp_bridge_/, '')
        if (!['project_session_search', 'project_session_read', 'ToolSearch', 'tool_search'].includes(name)) return 'HISTORY_UNEXPECTED_TOOL'
        if (name === 'project_session_search' && block.input?.query === marker) calls.set(block.id, 'search')
        else if (name === 'project_session_read' && block.input?.session_id === source && found) calls.set(block.id, 'read')
      }
      if (block.type !== 'tool_result' || block.is_error) continue
      const value = JSON.stringify(block.content ?? '')
      if (calls.get(block.tool_use_id) === 'search' && value.includes(source)) found = true
      if (calls.get(block.tool_use_id) === 'read' && value.includes(expected)) read = true
    }
    if (row.type === 'assistant' && text.includes(nonce + ':ok')) {
      if (!found) return 'HISTORY_SEARCH'
      if (!read) return 'HISTORY_READ'
      return text.trim() === expected + ' ' + nonce + ':ok' ? 'PASS' : 'HISTORY_ANSWER'
    }
  }
  return 'HISTORY_MISSING'
}

// Each direction gets a new pair of conversations in its own empty folder.
// The reader receives a search key, never the source conversation ID or answer.
export async function verifyNeighbours({ page, owned, metrics }) {
  if (!switchTarget) return
  metrics.neighbours = []
  for (const [writer, reader] of [[requested, switchTarget], [switchTarget, requested]]) {
    const cwd = 'history-' + randomUUID()
    await owned.exec(`require('fs').mkdirSync('/workspace/${cwd}')`)
    const tabs = []
    try {
      const first = await newTab(page, 'bypassPermissions', cwd, writer)
      tabs.push(first)
      const marker = 'lookup-' + randomUUID(), expected = randomUUID()
      const seed = 'acceptance-' + randomUUID()
      await turn(page, `Use no tools. Reply with exactly this line: ${marker} value=${expected} ${seed}:ok`)
      const original = await transcript(page, seed)
      complete(original, { target: writer })
      check(!original.tools.length && original.answers === 1, 'HISTORY_SEED')
      const source = (await raw(page, 'listTabs')).find(t => t.id === first)?.conversationId
      check(source, 'HISTORY_SOURCE')
      const tab = await newTab(page, 'bypassPermissions', cwd, reader)
      tabs.push(tab)
      const nonce = 'acceptance-' + randomUUID()
      const start = performance.now()
      await turn(page, `Only use Bridge server history tools. In this same project, find the OTHER conversation whose assistant reply contains ${marker}. Call project_session_search with query="${marker}", kinds=["assistant"], then project_session_read with the matching session_id, kinds=["assistant"], tail=1. No filesystem or shell. Return just the UUID after value= followed by one space and ${nonce}:ok`)
      const reply = await transcript(page, nonce)
      complete(reply, { target: reader })
      const current = (await raw(page, 'listTabs')).find(t => t.id === tab)?.conversationId
      check(current && current !== source && first !== tab && reply.answers === 1, 'HISTORY_DISTINCT')
      const verdict = await page.evaluate(inspectRecall, { tab, source, marker, nonce, expected })
      check(verdict === 'PASS', verdict)
      metrics.neighbours.push({ writer: writer.engine, reader: reader.engine, turnMs: Math.round(performance.now() - start) })
    } finally {
      for (const id of tabs.reverse()) await raw(page, 'closeTab', id)
    }
  }
}
