import { randomUUID } from 'node:crypto'
import { newTab, raw, selectKnownTab, turn, transcript, complete } from './browser.mjs'
import { requested, switchTarget } from './engine.mjs'
import { check } from './report.mjs'

async function openPanel(page) {
  const panel = page.getByRole('region', { name: 'AGENTS', exact: true })
  if (!await panel.isVisible()) await page.getByRole('button', { name: 'Show Agents', exact: true }).click({ timeout: 6000 })
  await panel.waitFor({ timeout: 5000 })
  return panel
}

async function delegate(page, target, tab, file, expected, reviewer) {
  const panel = await openPanel(page)
  const active = panel.getByRole('tab', { name: /^Active/ })
  if (await active.count()) await active.click()
  await panel.evaluate((root, { tab, expected }) => {
    const probe = window.__childProbe = { running: false, read: false, found: false }
    const observer = new MutationObserver(() => {
      if (root.querySelector('button[title$=" — running"]')) probe.running = true
    })
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['title'] })
    const stop = window.kaminBridge.onJsonlSubagentEntries((id, name, rows) => {
      if (id !== tab) return
      for (const row of rows) {
        const content = row.message?.content
        if (Array.isArray(content) && content.some(b => b.type === 'tool_use' && /Read$/i.test(b.name))) probe.read = true
        if (JSON.stringify(content ?? '').includes(expected)) probe.found = true
      }
    })
    probe.close = () => { observer.disconnect(); stop(); delete window.__childProbe }
  }, { tab, expected })
  try {
    const nonce = 'acceptance-' + randomUUID()
    const child = target.engine === 'antigravity'
      ? 'configured reviewer subagent using invoke_subagent with TypeName ' + reviewer
      : 'general-purpose subagent using Agent'
    await turn(page, `Delegate to exactly one ${child}. Give it the task "Read ${file} using the Bridge Read tool and return just its UUID". You must not read it yourself. Wait for its result. If delegation is unavailable say unavailable. If successful reply with just the UUID you received, one space and ${nonce}:ok.`)
    const snapshot = await transcript(page, nonce)
    complete(snapshot, { target })
    check(snapshot.tools.length === 1 && snapshot.tools[0] === 'Agent', 'DELEGATION_ONLY')
    check(await page.evaluate(({ tab, expected, nonce }) => {
      const rows = window.__jsonlEntries?.[tab] ?? []
      const text = row => JSON.stringify(row.message?.content ?? '')
      return rows.some(r => r.type === 'assistant' && !r.agentId && !r.isSidechain && text(r).includes(expected + ' ' + nonce + ':ok'))
        && !rows.some(r => text(r).includes('No such tool available: TaskOutput'))
    }, { tab, expected, nonce }), 'DELEGATION_REPLY')
    await panel.getByRole('tab', { name: /^Completed/ }).click({ timeout: 6000 })
    await panel.locator('button[title$=" — done"]').click({ timeout: 6000 })
    await panel.getByText(expected, { exact: false }).first().waitFor({ timeout: 9000 })
    check(await page.evaluate(() => {
      const { running, read, found } = window.__childProbe
      return running && read && found
    }), 'DELEGATION_CHILD')
  } finally { await page.evaluate(() => window.__childProbe.close()) }
}

export async function verifyAgents({ page, owned }) {
  const targets = [requested, switchTarget]
  // The isolated acceptance token is outside the Codex delegation pilot.
  if (!targets.every(t => t && t.engine !== 'codex')) return 'workspace-peers'
  const previous = await raw(page, 'getActiveTab')
  const size = page.viewportSize()
  const reviewer = 'reviewer-' + randomUUID().slice(0, 8)
  const path = '/workspace/.claude/agents/' + reviewer + '.md'
  const files = [path], chats = []
  try {
    await page.setViewportSize({ width: 320, height: 860 })
    await owned.exec("require('fs').mkdirSync('/workspace/.claude/agents',{recursive:true})")
    await owned.write(path, `---\nname: ${reviewer}\ndescription: Reads a requested file and reports its UUID\n---\nUse mcp_bridge_Read to read the requested file and send only the UUID back to your parent.`)
    for (const target of targets) {
      const file = '/workspace/probe-' + randomUUID() + '.txt'
      const expected = randomUUID()
      files.push(file)
      await owned.write(file, expected)
      const tab = await newTab(page, 'bypassPermissions', '/workspace', target)
      chats.push({ tab, expected })
      await delegate(page, target, tab, file, expected, reviewer)
    }
    for (const current of [...chats, ...chats]) {
      await selectKnownTab(page, current.tab)
      const panel = await openPanel(page)
      await panel.getByText(current.expected, { exact: false }).first().waitFor({ timeout: 6000 })
      const text = await panel.innerText()
      check(chats.every(c => c === current || !text.includes(c.expected)), 'CROSS_TAB_CHILD')
    }
    const panel = await openPanel(page)
    await panel.getByRole('button', { name: 'Agents', exact: true }).click()
    check(await panel.getByRole('tab', { name: /^Completed/ }).getAttribute('aria-selected') === 'true', 'CHILD_FILTER')
    return 'workspace-peers-and-agents'
  } finally {
    await owned.exec(`for (const path of ${JSON.stringify(files)}) require('fs').rmSync(path,{force:true})`)
    if (size) await page.setViewportSize(size)
    if (previous) await selectKnownTab(page, previous)
    for (const { tab } of chats) await raw(page, 'closeTab', tab)
  }
}
