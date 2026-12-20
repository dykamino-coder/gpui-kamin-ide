import { randomUUID } from 'node:crypto'
import { complete, newTab, transcript, turn, used } from './browser.mjs'
import { verifyLsp, verifyMonitors } from './plugin-checks.mjs'
import { check } from './report.mjs'

// The answer key is never included in the prompt. Only a boolean crosses back
// from the viewer. A previous tool result or a quoted prompt cannot satisfy it.
async function verifyReply(page, tab, request, expected, tool, file) {
  const nonce = 'acceptance-' + randomUUID()
  await turn(page, request + ' Reply with just the UUID followed by a space and ' + nonce + ':ok.')
  const snapshot = await transcript(page, nonce)
  complete(snapshot)
  if (tool) used(snapshot, tool)
  if (file) {
    for (const name of ['LspDefinition', 'LspReferences', 'LspDiagnostics']) used(snapshot, name)
    check(await page.evaluate(({ tab, nonce, expected, file }) => {
      const calls = new Map(), verified = new Set()
      const location = 'file://' + file + ':2:3'
      const warning = '[Warning] ' + file + ':2:3 ' + expected + ' (workspace-fixture) [fixture-warning]'
      let active = false
      for (const row of window.__jsonlEntries?.[tab] ?? []) {
        if (row.isMeta || row.isSidechain || row.agentId) continue
        const content = row.message?.content ?? []
        const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content
        const text = blocks.filter(b => b.type === 'text').map(b => b.text).join(' ')
        if (row.type === 'user' && text.trim()) active = text.includes(nonce)
        if (!active) continue
        for (const block of blocks) {
          if (row.type === 'assistant' && block.type === 'tool_use' && block.id && block.input?.file === file)
            calls.set(block.id, block.name?.split('__').pop()?.replace(/^mcp_bridge_/, ''))
          if (block.type !== 'tool_result' || block.is_error) continue
          const name = calls.get(block.tool_use_id)
          const value = JSON.stringify(block.content ?? '')
          if (name === 'LspDiagnostics' && value.includes(warning)) verified.add(name)
          if (['LspReferences', 'LspDefinition'].includes(name) && value.includes(location)) verified.add(name)
        }
        if (row.type === 'assistant' && text.includes(nonce + ':ok')) return verified.size === 3
      }
      return false
    }, { tab, nonce, expected, file }), 'LSP_TOOL_RESULTS')
  }
  check(await page.evaluate(({ tab, nonce, expected }) => {
    const entries = window.__jsonlEntries?.[tab] ?? []
    return window.bridgeCmd.state().activeTabId === tab && entries.some(entry => {
      if (entry.type !== 'assistant') return false
      const content = entry.message?.content
      const text = typeof content === 'string' ? content :
        (content ?? []).filter(block => block.type === 'text').map(block => block.text).join('')
      return text.includes(expected + ' ' + nonce + ':ok')
    })
  }, { tab, nonce, expected }), tool ? 'LSP_AGENT_REPLY' : 'MONITOR_AGENT_REPLY')
}

export function pluginScenarios(state) {
  return {
    async 'plugin-lsp'() {
      const { page, owned } = state
      await verifyLsp(page, owned, '/workspace', () => newTab(page), (id, input, value, afterRestart) => {
        const extra = afterRestart
          ? ' Then call both LspDefinition and LspReferences with the same arguments and LspDiagnostics with just the file argument. Wait for all results.'
          : ''
        return verifyReply(page, id, `Use LspHover with exactly ${JSON.stringify(input)}.${extra} Return the UUID in the hover result. Do not read the file directly.`,
          value, 'LspHover', afterRestart ? input.file : undefined)
      })
      return 'lsp-document-tools-style'
    },
    async monitors() {
      const { page, owned } = state
      await verifyMonitors(page, owned, '/workspace', () => newTab(page), async (id, marker) => {
        await page.evaluate(() => window.bridgeCmd.waitForIdle({ timeoutMs: 30000 }))
        await verifyReply(page, id, 'Return the UUID from the latest watch notification of plugin acceptance-monitor@local. Do not use tools.', marker)
      })
      return 'monitor-tab-lifecycle'
    },
  }
}
