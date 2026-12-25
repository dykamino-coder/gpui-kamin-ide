import { randomUUID } from 'node:crypto'
import { raw } from './browser.mjs'
import { poll } from './resources.mjs'
import { check } from './report.mjs'

// Both windows are still bound to the PostToolUse chat. Compare tool output
// in the page and keep command bodies and session IDs out of reports.
export async function verifyPeerServices(first, second, tab) {
  const pages = [first, second]
  const unknown = randomUUID()
  const versions = []
  const models = []
  for (const page of pages) {
    const current = (await raw(page, 'listTabs')).find(t => t.id === tab)
    const connection = await raw(page, 'getConnectionState')
    check(current?.sessionId && connection.status === 'connected' &&
      connection.sessionId === current.sessionId, 'PEER_SESSION')
    const model = await raw(page, 'getTabModel', tab)
    check(typeof model === 'string' && model.trim() && await raw(page, 'getTabModel', unknown) === null, 'PEER_MODEL')
    models.push(model)
    check(await raw(page, 'getCwd') === '/workspace' && await raw(page, 'isVscodeAvailable') === false, 'PEER_HOST')
    versions.push(await page.evaluate(() => window.kaminBridge.getVersion()))
    check(await page.evaluate(async ({ tab, unknown }) => {
      const b = window.kaminBridge
      const rows = await b.getToolUsageEntries(tab, 'Bash')
      const calls = new Set()
      let paired = false
      for (const row of rows) for (const block of row.message.content) {
        if (block.type === 'tool_use' && /(^|__)Bash$/.test(block.name) && block.id) calls.add(block.id)
        else if (block.type === 'tool_result' && calls.has(block.tool_use_id)) paired = true
        else return false
      }
      return paired && (await b.getToolUsageEntries(unknown, 'Bash')).length === 0
    }, { tab, unknown }), 'PEER_TOOL_HISTORY')
  }
  check(models[0] === models[1], 'PEER_MODEL_MISMATCH')
  check(/^\d+\.\d+\.\d+/.test(versions[0]) && versions[0] === versions[1], 'PEER_VERSION')
  try {
    for (const page of pages) await page.evaluate(() => {
      const names = []
      window.__toolPeer = { names, stop: window.kaminBridge.onToolUsageOpen(name => names.push(name)) }
    })
    await first.evaluate(() => window.kaminBridge.openToolUsage('Bash'))
    for (const page of pages) await poll(() => page.evaluate(() =>
      window.__toolPeer.names.length === 1 && window.__toolPeer.names[0] === 'Bash'), { code: 'PEER_OPEN_TOOL' })
  } finally {
    for (const page of pages) await page.evaluate(() => { window.__toolPeer?.stop(); delete window.__toolPeer })
  }
  const enabled = async page => (await raw(page, 'getNotifications')).backgroundToasts
  const initial = await enabled(first)
  check(typeof initial === 'boolean' && await enabled(second) === initial, 'PEER_NOTIFICATIONS')
  const set = (page, backgroundToasts) => page.evaluate(value =>
    window.kaminBridge.setNotifications({ backgroundToasts: value }), backgroundToasts)
  try {
    await set(first, !initial)
    await poll(async () => await enabled(second) === !initial, { code: 'PEER_TOGGLE' })
  } finally {
    await set(second, initial)
    await poll(async () => await enabled(first) === initial, { code: 'PEER_RESTORE' })
  }
}
