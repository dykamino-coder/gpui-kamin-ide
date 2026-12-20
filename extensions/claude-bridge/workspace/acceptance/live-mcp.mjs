import { randomUUID } from 'node:crypto'
import { raw } from './browser.mjs'
import { check } from './report.mjs'
import { poll } from './resources.mjs'

// Exercise the same disposable stdio connector the model just used. Never
// retain connector settings, raw logs or unrelated server events in reports.
export async function verifyMcpLifecycle(page, id) {
  const call = (method, ...args) => raw(page, method, id, ...args)
  const listed = async () => (await raw(page, 'getMcpServers')).filter(s => s.id === id)
  const uri = 'acceptance://note'
  const read = () => call('readMcpResource', uri)
  const value = randomUUID()
  check((await call('getMcpResources')).some(r => r.uri === uri && r.name === 'acceptance-note'), 'MCP_RESOURCES')
  check((await call('getMcpPrompts')).some(p => p.name === 'acceptance_echo'), 'MCP_PROMPTS')
  const note = await read()
  check(note.ok && note.result.contents.some(c => c.uri === uri && c.text === 'acceptance-note-v1'), 'MCP_READ')
  const prompt = await call('getMcpPrompt', 'acceptance_echo', { value })
  check(prompt.ok && prompt.result.messages.some(m => m.role === 'user' && m.content.type === 'text' &&
    m.content.text === 'received-' + value), 'MCP_PROMPT_ARGUMENT')
  await page.evaluate(id => {
    const api = window.kaminBridge
    const state = window.__mcpLifecycle = { logged: false, cleared: 0, renamed: false, removed: false, stops: [] }
    state.stops.push(api.onMcpTestLog(e => {
      if (e.id === id && e.entry.msg.startsWith('[test] ok')) state.logged = true
    }))
    state.stops.push(api.onMcpTestLogCleared(e => { if (e.id === id) state.cleared++ }))
    state.stops.push(api.onMcpServersChanged(rows => {
      const row = rows.find(s => s.id === id)
      if (row?.name === 'acceptance_renamed') state.renamed = true
      if (state.renamed && !row) state.removed = true
    }))
  }, id)
  try {
    const test = await call('testMcpServer')
    check(test.ok && test.tools.includes('acceptance_record'), 'MCP_RETEST')
    const logs = await call('getMcpTestLog')
    check(logs.some(e => e.msg.startsWith('[test] ok')), 'MCP_TEST_LOG')
    await poll(() => page.evaluate(() => window.__mcpLifecycle.logged && window.__mcpLifecycle.cleared > 0),
      { code: 'MCP_TEST_EVENTS' })
    const before = await page.evaluate(() => window.__mcpLifecycle.cleared)
    await call('clearMcpTestLog')
    check((await call('getMcpTestLog')).length === 0, 'MCP_CLEAR')
    await poll(() => page.evaluate(n => window.__mcpLifecycle.cleared === n + 1, before), { code: 'MCP_CLEAR_EVENT' })
    const updated = await call('updateMcpServer', { name: 'acceptance_renamed' })
    const rows = await listed()
    check(updated.id === id && rows.length === 1 && rows[0].name === 'acceptance_renamed', 'MCP_RENAME')
    await poll(() => page.evaluate(() => window.__mcpLifecycle.renamed), { code: 'MCP_RENAME_EVENT' })
    await call('toggleMcpServer', false)
    const off = (await listed())[0]
    check(off?.enabled === false && off.status === 'disconnected' && (await read()).ok === false, 'MCP_DISABLED')
    await call('toggleMcpServer', true)
    const on = (await listed())[0]
    check(on?.enabled && on.status === 'connected' && (await read()).ok, 'MCP_RECONNECTED')
    await call('removeMcpServer')
    check(!(await listed()).length && (await read()).ok === false, 'MCP_REMOVED')
    await poll(() => page.evaluate(() => window.__mcpLifecycle.removed), { code: 'MCP_REMOVE_EVENT' })
  } finally {
    await page.evaluate(() => {
      for (const stop of window.__mcpLifecycle.stops) stop()
      delete window.__mcpLifecycle
    })
  }
}
