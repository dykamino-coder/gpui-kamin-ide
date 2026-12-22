import { requested, verifyReply } from './engine.mjs'
import { check, CheckFailure } from './report.mjs'
import { poll } from './resources.mjs'

export async function raw(page, method, ...args) {
  return page.evaluate(({ method, args }) => window.bridgeCmd.raw(method, ...args), { method, args })
}
// Only for isolated acceptance volumes created empty by OwnedResources.
export async function closePrivateTabs(page) {
  for (const tab of await raw(page, 'listTabs')) await raw(page, 'closeTab', tab.id)
  // Not waitForFunction: it takes the promise of an async condition for a pass.
  await poll(async () => (await raw(page, 'listTabs')).length === 0, { timeout: 5000 })
}

const notificationPages = new WeakSet()
export async function handleNotifications(page) {
  if (notificationPages.has(page)) return
  // Host notifications use modal browser effects. Acknowledge only their real
  // Dismiss control; permission prompts and other browser actions stay intact.
  // A notice behind a modal is inert. Trying to click it would block the
  // very action (e.g. Download) that has to close the modal first.
  const messages = page.locator('dialog.browser-effect:modal, body:not(:has(dialog:modal)) dialog.browser-effect[open]').filter({
    has: page.getByRole('button', { name: 'Dismiss', exact: true }),
  }).last()
  await page.addLocatorHandler(messages, async dialog => {
    // The notification may disappear or become inert between the handler
    // trigger and its action. Never wait for a replacement notification.
    await dialog.getByRole('button', { name: 'Dismiss', exact: true }).evaluateAll(buttons => {
      const button = buttons[0]
      if (button && (!document.querySelector('dialog:modal') || button.closest('dialog:modal'))) button.click()
    })
  }, { noWaitAfter: true })
  notificationPages.add(page)
}
export async function ready(page, origin) {
  await handleNotifications(page)
  await page.goto(origin, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => !!window.bridgeCmd, null, { timeout: 30_000 })
}
// The host may already list a tab before the new document has applied its
// initial snapshot. Wait for that exact ID, never switch to a fallback tab.
export async function selectKnownTab(page, id, { pendingPermission = false } = {}) {
  try {
    await page.waitForFunction(id => window.bridgeCmd.tabs().some(t => t.id === id), id, { timeout: 5000 })
  } catch { throw new CheckFailure('TAB_NOT_REGISTERED') }
  if (pendingPermission) {
    // Waiting for idle here would wait for our own permission response.
    await page.evaluate(id => { void window.bridgeCmd.switchTab(id).catch(() => {}) }, id)
    await page.waitForFunction(id => {
      const s = window.bridgeCmd.state()
      return s.activeTabId === id && s.boundTabId === id
    }, id)
    return
  }
  await page.evaluate(id => window.bridgeCmd.switchTab(id), id)
}

export async function openChat(page, { cwd = '/workspace', conversationId, target = requested } = {}) {
  await handleNotifications(page)
  const config = { ...await raw(page, 'getConfig'), ...target, cwd }
  const id = conversationId
    ? await raw(page, 'resumeSession', { ...config, conversationId })
    : await raw(page, 'createTab', config)
  await selectKnownTab(page, id)
  if (target) {
    const tab = (await raw(page, 'listTabs')).find(t => t.id === id)
    check(tab?.engine === target.engine && tab.model === target.model, 'TAB_ENGINE_MISMATCH')
    check(await page.evaluate(id => window.bridgeCmd.state().activeTabId === id, id), 'TAB_NOT_ACTIVE')
  }
  return id
}

export async function newTab(page, mode = 'bypassPermissions', cwd, target) {
  const id = await openChat(page, { cwd, target })
  await raw(page, 'changePermissionMode', id, mode)
  return id
}
async function turnWaitFailure(page, code) {
  try {
    const state = await page.evaluate(() => {
      const s = window.bridgeCmd.state()
      return { stateEntries: s.entryCount, busy: s.busy, working: s.working,
        promptReady: s.promptReady, settling: s.settling, queued: s.queued,
        boundMatchesActive: s.boundTabId === s.activeTabId }
    })
    console.log('turn-state:', JSON.stringify({ stage: code, ...state }))
  } catch { /* A lost page must not replace the original fixed failure code. */ }
  throw new CheckFailure(code)
}
export async function turn(page, prompt, onEntry) {
  const marker = prompt.match(/acceptance-[a-f0-9-]+/)?.[0]
  check(marker, 'TURN_MARKER')
  const tab = await page.evaluate(prompt => {
    const id = window.bridgeCmd.state().activeTabId
    const turn = window.__acceptanceTurn = { rejected: false }
    turn.stop = window.kaminBridge.onSubmission((tab, receipt) => {
      if (tab !== id) return
      if (receipt.preview && prompt.startsWith(receipt.preview) &&
          (receipt.truncated || receipt.preview === prompt)) turn.id = receipt.id
      if (turn.id && receipt.id === turn.id && receipt.rejected) turn.rejected = true
    })
    try { return window.bridgeCmd.send(prompt, id) }
    catch (error) { turn.stop(); delete window.__acceptanceTurn; throw error }
  }, prompt)
  // An old prompt-ready frame can briefly precede the submitted turn. Require
  // its own user entry before measuring quiescence, rather than pre-send calm.
  await page.waitForFunction(({ tab, marker }) => {
    if (window.__acceptanceTurn.rejected) return true
    const state = window.bridgeCmd.state()
    const entries = window.__jsonlEntries?.[tab] ?? []
    return state.activeTabId === tab && entries.some(e => e.type === 'user' && !e.isMeta &&
      (typeof e.message?.content === 'string' ? e.message.content :
        (e.message?.content ?? []).filter(b => b.type === 'text').map(b => b.text ?? '').join('\n')).includes(marker))
  }, { tab, marker }, { timeout: 180_000 }).catch(() => turnWaitFailure(page, 'TURN_ENTRY_WAIT'))
    .finally(async () => {
      const rejected = await page.evaluate(() => {
        const turn = window.__acceptanceTurn
        turn.stop()
        delete window.__acceptanceTurn
        return turn.rejected
      }).catch(() => false)
      check(!rejected, 'TURN_SUBMISSION_REFUSED')
    })
  onEntry?.()
  await page.evaluate(() => window.bridgeCmd.waitForIdle({ timeoutMs: 180_000 }))
    .catch(() => turnWaitFailure(page, 'TURN_IDLE_WAIT'))
}
// Inspect the real viewer store, rather than truncated entry previews or model prose.
// Full content stays in browser memory; only IDs/counts, engine metadata and tool names cross to Node.
export async function transcript(page, nonce, expectedProof) {
  return page.evaluate(({ nonce, expectedProof }) => {
    const state = window.bridgeCmd.state()
    const id = state.activeTabId
    const all = window.__jsonlEntries?.[id] ?? []
    const messages = all.filter(e => ['user', 'assistant'].includes(e.type))
    const blocks = e => typeof e.message?.content === 'string'
      ? [{ type: 'text', text: e.message.content }] : (e.message?.content ?? [])
    const text = e => blocks(e).filter(b => b.type === 'text').map(b => b.text ?? '').join('\n')
    const ids = messages.map(e => e.uuid).filter(Boolean)
    // Keep restart/duplicate checks global, but bind evidence to one prompt.
    // Tool results also have role user and don't start a new turn.
    let users = 0, answers = 0, active = false, answer, apiFailure
    const calls = [], results = new Set()
    for (const entry of messages) {
      const content = text(entry)
      // Antigravity can append a system message with role user after a
      // switch. Preserve its ID for replay checks without starting a turn.
      if (entry.type === 'user' && !entry.isMeta && content.trim()) {
        active = content.includes(nonce)
        if (active) users++
      }
      if (!active) continue
      if (entry.type === 'assistant' && entry.isApiErrorMessage === true) {
        apiFailure = entry.error === 'rate_limit' ? 'ENGINE_RATE_LIMIT' : 'ENGINE_API_ERROR'
        continue
      }
      if (entry.type === 'assistant' && content.includes(`${nonce}:ok`)) { answer = entry; answers++ }
      for (const block of blocks(entry)) {
        if (entry.type === 'assistant' && block.type === 'tool_use') calls.push(block)
        if (block.type === 'tool_result' && block.tool_use_id) results.add(block.tool_use_id)
      }
    }
    // Bind the optional exact proof to the same answer as the engine and
    // tool checks. Neither the value nor the model's text leaves the page.
    let proof
    if (expectedProof !== undefined && answer && answers === 1 && !answer.isSidechain && !answer.agentId) {
      const value = blocks(answer).filter(b => b.type === 'text').map(b => b.text ?? '').join('').trim()
      proof = value === expectedProof + ' ' + nonce + ':ok' ? 'exact' : value.includes(expectedProof) ? 'format' : 'wrong'
    }
    return { proof, stateEntries: state.entryCount, renderedEntries: all.length, busy: state.busy,
      working: state.working, promptReady: state.promptReady, settling: state.settling,
      boundMatchesActive: state.boundTabId === id, ids, duplicateIds: ids.length - new Set(ids).size,
      users, answers, done: !!answer, apiFailure: answer ? undefined : apiFailure, engine: answer?.engine, model: answer?.message?.model,
      tools: calls.map(b => b.name),
      unresolved: calls.filter(c => !results.has(c.id)).length }
  }, { nonce, expectedProof })
}
export function complete(snapshot, { baseline = [], code = 'TRANSCRIPT', target } = {}) {
  check(!snapshot.apiFailure, snapshot.apiFailure)
  if (!snapshot.ids.length) console.log('transcript-state:', JSON.stringify({
    stateEntries: snapshot.stateEntries, renderedEntries: snapshot.renderedEntries, busy: snapshot.busy,
    working: snapshot.working, promptReady: snapshot.promptReady, settling: snapshot.settling,
    boundMatchesActive: snapshot.boundMatchesActive }))
  const assertions = [
    [snapshot.ids.length > 0, 'EMPTY'], [snapshot.duplicateIds === 0, 'DUPLICATE'],
    [snapshot.users === 1, 'USER_COUNT'], [snapshot.done, 'REPLY'],
    [snapshot.unresolved === 0, 'UNRESOLVED_TOOL'], [baseline.every(id => snapshot.ids.includes(id)), 'BASELINE'],
  ]
  for (const [valid, reason] of assertions) check(valid, code === 'TRANSCRIPT' ? `${code}_${reason}` : code)
  verifyReply(snapshot, target)
}
export function used(snapshot, name) {
  check(snapshot.tools.some(n => n === name || n.endsWith(`__${name}`)), `TOOL_${name.toUpperCase()}`)
}
export async function heap(context, page) {
  const session = await context.newCDPSession(page)
  try {
    await session.send('HeapProfiler.collectGarbage')
    const { usedSize, totalSize } = await session.send('Runtime.getHeapUsage')
    return { usedBytes: usedSize, totalBytes: totalSize, method: 'CDP Runtime.getHeapUsage after GC' }
  } finally { await session.detach() }
}
