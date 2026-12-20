import { randomUUID } from 'node:crypto'
import { complete, raw, transcript, turn } from './browser.mjs'
import { verifyEffort } from './effort.mjs'
import { requested, switchTarget } from './engine.mjs'
import { check, CheckFailure } from './report.mjs'

export async function switchReady(page, id, draft, target) {
  return page.evaluate(async ({ id, draft, target }) => {
    const cmd = window.bridgeCmd
    const start = performance.now()
    // A CLI may briefly own its prompt again after restoring an effort.
    // Count that wait within the same deadline. Never retry a command or
    // follow a different tab, pending submission or active model turn.
    let beforeCommandMs = 0
    if (target) {
      for (;;) {
        const state = cmd.state()
        if (state.activeTabId !== id || state.boundTabId !== id || state.working || state.queued || state.compacting)
          throw new Error('Chat changed before switch')
        if (performance.now() - start >= 30_000) return { sourceTimeout: true }
        if (!state.busy && !state.settling && state.promptReady) break
        await new Promise(resolve => requestAnimationFrame(resolve))
        beforeCommandMs = Math.ceil(performance.now() - start)
      }
    }
    let received = false
    let eventMs
    const server = {}
    const stop = target
      ? window.kaminBridge.onSessionRestarted((tab, data) => {
        if (received || tab !== id || data?.engine !== target.engine || data.model !== target.model) return
        received = true
        eventMs = Math.ceil(performance.now() - start)
        // Report only server phase counters from this switch. No conversation
        // IDs, error notices or timing from an earlier visit to the tab.
        for (const key of ['prepareMs', 'startMs', 'deliveryMs', 'nativePrepareMs', 'nativeReadMs', 'nativeIndexMs', 'nativeWriteMs', 'nativeDispatchMs', 'nativeAckMs', 'nativeRecoveryMs', 'settleMs', 'retireMs', 'tailMs', 'finishMs', 'totalMs', 'contextBytes']) {
          const value = data.engineSwitch?.[key]
          if (Number.isFinite(value) && value >= 0) server[key] = value
        }
      })
      : window.kaminBridge.onTabSwitched(tab => { if (tab === id) received = true })
    try {
      if (target) cmd.changeModel(id, target.model, target.engine)
      else await cmd.switchTab(id)
      while (performance.now() - start < 30_000) {
        await new Promise(resolve => requestAnimationFrame(resolve))
        const s = cmd.state()
        const input = document.querySelector('#prompt-input')
        if (!received || s.activeTabId !== id || s.boundTabId !== id || s.busy || s.settling ||
          !s.promptReady || !input || input.disabled || input.readOnly || input.value !== draft) continue
        const label = document.querySelectorAll('#input-controls .perm-trigger')[1]?.querySelector('span')?.textContent
        const ms = Math.ceil(performance.now() - start)
        return { ms, label, ...(target ? { phases: { beforeCommandMs, eventMs, eventToInputMs: ms - eventMs, server } } : {}) }
      }
      return { received }
    } finally { stop() }
  }, { id, draft, target })
}

async function verifyTabs(page, [first, second], metrics) {
  const input = page.locator('#prompt-input')
  const cdp = await page.context().newCDPSession(page)
  const times = metrics.tabSwitchMs = { normal: [], cpu4x: [] }
  let label
  try {
    await input.fill(second.n)
    for (const rate of [1, 4]) {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate })
      for (const chat of [first, second]) {
        const initial = rate === 1 && chat === first
        const ready = await switchReady(page, chat.id, initial ? '' : chat.n)
        check(ready.ms, ready.received ? 'TAB_INPUT_TIMEOUT' : 'TAB_EVENT_TIMEOUT')
        times[rate === 1 ? 'normal' : 'cpu4x'].push(ready.ms)
        check(ready.label && (!label || label === ready.label), 'TAB_MODEL_LABEL')
        label = ready.label
        const t = await transcript(page, chat.n)
        complete(t)
        check(t.ids.length === chat.ids.length && t.ids.every((id, i) => id === chat.ids[i]), 'TAB_HISTORY')
        const other = await transcript(page, chat === first ? second.n : first.n)
        check(!other.users && !other.answers, 'TAB_MIXED_HISTORY')
        if (initial) await input.fill(first.n)
        if (rate === 4) await input.fill('')
      }
    }
  } finally {
    try { await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }) }
    finally { await cdp.detach() }
  }
  return label
}

// Runs in the page. Track painted order, including a reply that briefly
// appears before a late user echo and is later sorted into the right place.
export function watchTurnOrder(marker) {
  const start = performance.now()
  const times = {}
  let frame
  const find = role => [...document.querySelectorAll('.jsonl-entry-' + role)]
    .find(node => node.textContent.includes(marker) && node.getClientRects().length)
  const sample = () => {
    const user = find('user')
    const reply = find('assistant')
    const elapsed = Math.ceil(performance.now() - start)
    if (user) times.userMs ??= elapsed
    if (reply) {
      times.replyMs = elapsed
      times.ordered = !!user && user.getBoundingClientRect().top < reply.getBoundingClientRect().top
    } else frame = requestAnimationFrame(sample)
  }
  frame = requestAnimationFrame(sample)
  window.__switchTurn = {
    times,
    stop() { cancelAnimationFrame(frame); delete window.__switchTurn },
  }
}

async function orderedTurn(page, marker, prompt, sample) {
  await page.evaluate(watchTurnOrder, marker)
  try {
    await turn(page, prompt)
    await page.waitForFunction(() => window.__switchTurn.times.replyMs !== undefined, null, { timeout: 5000 })
      .catch(async () => {
        const evidence = await transcript(page, marker)
        throw new CheckFailure(evidence.apiFailure ?? (evidence.done ? 'ENGINE_REPLY_NOT_RENDERED' : 'ENGINE_REPLY_MISSING'))
      })
    const { ordered, userMs, replyMs } = await page.evaluate(() => window.__switchTurn.times)
    check(ordered && userMs <= replyMs, 'ENGINE_ECHO_ORDER')
    Object.assign(sample, { userMs, replyMs })
  } finally {
    await page.evaluate(() => window.__switchTurn?.stop()).catch(() => {})
  }
}

export async function verifySwitches(page, chats, metrics) {
  const original = await verifyTabs(page, chats, metrics)
  if (!switchTarget) return 'tab-roundtrip'
  const { id, n } = chats[1]
  let previous = n
  metrics.engineSwitchMs = []
  let cycles = 0
  let baseline = chats[1].ids
  const route = [switchTarget, requested, switchTarget, requested]
  for (const [index, target] of route.entries()) {
    const ready = await switchReady(page, id, '', target)
      .catch(() => { throw new CheckFailure('ENGINE_CHANGE_REFUSED') })
    check(!ready.sourceTimeout, 'ENGINE_SOURCE_TIMEOUT')
    check(ready.ms, ready.received ? 'ENGINE_INPUT_TIMEOUT' : 'ENGINE_EVENT_TIMEOUT')
    const sample = { engine: target.engine, cycle: Math.floor(index / 2) + 1, ms: ready.ms, ...ready.phases }
    metrics.engineSwitchMs.push(sample)
    check(ready.label && (target === requested ? ready.label === original : ready.label !== original), 'ENGINE_LABEL')
    const tab = (await raw(page, 'listTabs')).find(t => t.id === id)
    check(tab?.engine === target.engine && tab.model === target.model, 'ENGINE_HOST_MODEL')
    const next = `acceptance-${randomUUID()}`
    // Do not put the preceding UUID in the new request. The other engine
    // must read it from the conversation without a filesystem lookup.
    await orderedTurn(page, next, `Reply with exactly two lines. First line: ${next}:ok. Second line: copy the acceptance UUID marker ending with :ok from the FIRST line of the previous assistant reply. Do not use tools.`, sample)
    const t = await transcript(page, next)
    complete(t, { target, baseline })
    baseline = t.ids
    check(!t.tools.length && t.answers === 1, 'ENGINE_REPLY')
    const recalled = await page.evaluate(({ id, previous, next }) =>
      window.__jsonlEntries[id].some(e => {
        if (e.type !== 'assistant') return false
        const c = e.message?.content
        const text = typeof c === 'string' ? c : (c ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n')
        return text.includes(next + ':ok') && text.includes(previous + ':ok')
      }), { id, previous, next })
    check(recalled, 'ENGINE_CONTEXT')
    check((await transcript(page, n)).done, 'ENGINE_HISTORY')
    if (await verifyEffort(page, id, target, next, t, metrics)) cycles++
    previous = next
  }
  return cycles === route.length ? 'engine-effort-roundtrip' : 'engine-roundtrip'
}
