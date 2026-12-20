import { randomUUID } from 'node:crypto'
import { complete, raw, ready, selectKnownTab, transcript, turn, used } from './browser.mjs'
import { check, CheckFailure } from './report.mjs'

const todoPanel = page => page.getByRole('region', { name: 'AGENTS', exact: true })
async function openTodos(page) {
  await page.getByRole('button', { name: 'Show Agents', exact: true }).click()
  await todoPanel(page).getByRole('tab', { name: 'Todos', exact: true }).click()
}

export function verifyObservation(sample, writing) {
  check(sample.pending === 1 && sample.completed === 1 && sample.matched, 'TODO_ACTIVITY')
  check(sample.expected, 'TODO_CONTENT')
  check(Number.isFinite(sample.pendingMs) && sample.pendingMs >= 0, 'TODO_PENDING_TIME')
  check(Number.isFinite(sample.durationMs) && sample.durationMs >= 0, 'TODO_DURATION')
  const timings = { requestToPendingMs: sample.pendingMs, clientAndDeliveryMs: sample.durationMs }
  if (sample.permissionMs !== undefined) timings.requestToPermissionMs = sample.permissionMs
  if (writing) {
    check(Number.isFinite(sample.entryMs) && Number.isFinite(sample.visibleMs), 'TODO_PROJECTION')
    timings.requestToVisibleMs = sample.visibleMs
    timings.entryToVisibleMs = sample.visibleMs - sample.entryMs
  }
  return timings
}

// Keep all raw MCP inputs and outputs in the page. The list marker is never
// part of the read request, so the tool itself has to recover it.
async function observe(page, tab, tool, marker, responder = false) {
  await page.evaluate(({ tab, tool, marker, responder }) => {
    let start = performance.now()
    const now = () => Math.round(performance.now() - start)
    const sample = { pending: 0, completed: 0 }
    let request
    // Only one browser answers the disposable tab's exact fixture request.
    // Both todo tools ask by default, including the read after restart.
    const offPermission = window.kaminBridge.onPermissionRequest((id, req) => {
      if (!responder || id !== tab || req.toolName !== tool || sample.approved) return
      const items = req.input?.todos
      if (tool === 'TodoWrite' && !(items?.length === 1 && items[0]?.content === marker &&
        items[0]?.status === 'pending')) return
      if (tool === 'TodoList' && Object.keys(req.input ?? {}).length) return
      sample.approved = req.requestId
      sample.permissionMs = now()
      window.kaminBridge.respondPermission(req.requestId, 'allow_once', id)
    })
    const offActivity = window.kaminBridge.onMcpActivity((id, call) => {
      if (id !== tab || call.toolName !== tool) return
      if (call.status === 'pending') {
        sample.pending++
        sample.pendingMs = now()
        request = call.requestId
        return
      }
      if (call.status !== 'completed') return
      sample.completed++
      sample.matched = !!request && request === call.requestId
      sample.durationMs = call.durationMs
      if (tool === 'TodoWrite') {
        const items = call.input?.todos
        sample.expected = items?.length === 1 && items[0]?.content === marker && items[0]?.status === 'pending'
      } else {
        try {
          const items = JSON.parse(call.result.content[0].text)
          sample.expected = items.length === 1 && items[0]?.content === marker && items[0]?.status === 'pending'
        } catch { sample.expected = false }
      }
    })
    const offEntries = window.kaminBridge.onJsonlEntries((id, entries) => {
      if (id !== tab || sample.entryMs !== undefined || tool !== 'TodoWrite') return
      if (entries.some(row => row.type === 'assistant' && Array.isArray(row.message?.content) &&
        row.message.content.some(b => b.type === 'tool_use' && b.name?.split('__').at(-1) === tool &&
          b.input?.todos?.[0]?.content === marker))) sample.entryMs = now()
    })
    const panel = document.querySelector('.ws-agents')
    const watcher = new MutationObserver(() => {
      if (panel.innerText.includes(marker)) {
        sample.visibleMs = now()
        watcher.disconnect()
      }
    })
    if (tool === 'TodoWrite') watcher.observe(panel, { subtree: true, childList: true, characterData: true })
    window.__todoProbe = {
      sample, start() { start = performance.now() },
      stop() { offPermission(); offActivity(); offEntries(); watcher.disconnect() },
    }
  }, { tab, tool, marker, responder })
}

async function finish(page) {
  return page.evaluate(() => {
    const probe = window.__todoProbe
    probe?.stop()
    delete window.__todoProbe
    return probe?.sample
  })
}

async function showMarker(page, marker) {
  await todoPanel(page).getByText(marker, { exact: true }).waitFor({ timeout: 10000 })
    .catch(() => { throw new CheckFailure('TODO_NOT_VISIBLE') })
}

export async function writeTodos({ page, owned, context, metrics }, id) {
  const second = await context.newPage()
  const pages = [page, second]
  const marker = 'todo-' + randomUUID()
  const n = 'acceptance-' + randomUUID()
  try {
    await ready(second, owned.origin)
    await Promise.all(pages.map(async p => {
      await openTodos(p)
      check(await raw(p, 'getActiveTab') === id, 'TODO_TAB')
      await observe(p, id, 'TodoWrite', marker, p === page)
    }))
    await Promise.all(pages.map(p => p.evaluate(() => window.__todoProbe.start())))
    await turn(page, `Use the Bridge TodoWrite tool once with {"todos":[{"content":"${marker}","status":"pending"}]}. Keep the list unchanged after this. Reply exactly ${n}:ok.`)
    const t = await transcript(page, n)
    complete(t)
    used(t, 'TodoWrite')
    await Promise.all(pages.map(p => showMarker(p, marker)))
    metrics.todoWrite = await Promise.all(pages.map(async p => verifyObservation(await finish(p), true)))
    return marker
  } finally {
    await finish(page).catch(() => {})
    await second.close()
  }
}

export async function readTodos({ page, metrics }, id, marker) {
  const n = 'acceptance-' + randomUUID()
  await selectKnownTab(page, id)
  await openTodos(page)
  await showMarker(page, marker)
  await observe(page, id, 'TodoList', marker, true)
  try {
    await turn(page, `Check the current saved list with the Bridge TodoList tool once. Do not write or change any items. Reply exactly ${n}:ok.`)
    const t = await transcript(page, n)
    complete(t)
    used(t, 'TodoList')
    check(!t.tools.some(name => name.split('__').at(-1) === 'TodoWrite'), 'TODO_REWRITTEN')
    metrics.todoRead = verifyObservation(await finish(page), false)
    await showMarker(page, marker)
  } finally { await finish(page).catch(() => {}) }
}
