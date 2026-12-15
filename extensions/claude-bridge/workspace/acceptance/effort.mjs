import { complete, raw, transcript } from './browser.mjs'
import { check, CheckFailure } from './report.mjs'
import { poll } from './resources.mjs'

// Only ask for levels the selected model advertises. Antigravity encodes
// effort in a model variant. Other engines retain the same model ID.
export function effortCycle(entry, tab) {
  const levels = entry.reasoningEfforts ?? []
  const original = tab.effort
  const model = level => entry.efforts?.[level] ?? tab.model
  if (!levels.includes(original) || (entry.efforts && entry.efforts[original] !== tab.model)) return []
  const other = ['low', 'high', ...levels].find(level =>
    level !== original && levels.includes(level) && (!entry.efforts || entry.efforts[level]))
  return other ? [other, original].map(effort => ({ effort, model: model(effort) })) : []
}

// A restart notification can arrive before the CLI has consumed /effort.
// Report only fixed causes, never host records, prompts or session ids.
export function effortBlocker(tab, expected, state) {
  if (tab?.engine !== expected.engine) return 'EFFORT_ENGINE'
  if (tab.model !== expected.model) return 'EFFORT_MODEL'
  if (tab.effort !== expected.effort) return 'EFFORT_LEVEL'
  if (!state.bound) return 'EFFORT_TAB'
  if (state.connectionStatus !== 'connected') return 'EFFORT_CONNECTION'
  if (state.settling) return 'EFFORT_REPLAY'
  if (state.queued) return 'EFFORT_QUEUE'
  if (state.working) return 'EFFORT_WORKING'
  if (!state.promptReady) return 'EFFORT_PROMPT'
  if (state.busy) return 'EFFORT_BUSY'
}

// Run in the active browser page. Time the first editable frame after the
// matching restart, independently of the subsequent host round trip.
export function measureEffort({ id, next }) {
  const bridge = window.kaminBridge
  const start = performance.now()
  return new Promise(resolve => {
    let frame, eventMs
    const done = result => {
      clearTimeout(timer)
      if (frame !== undefined) cancelAnimationFrame(frame)
      stop()
      resolve(result)
    }
    const sample = () => {
      const s = window.bridgeCmd.state()
      const input = document.querySelector('#prompt-input')
      if (s.activeTabId === id && s.boundTabId === id && s.connectionStatus === 'connected' &&
          s.promptReady && !s.busy && !s.working && !s.queued && !s.settling && !s.compacting &&
          input && !input.disabled && !input.readOnly && input.getClientRects().length) {
        done({ eventMs, readyMs: Math.ceil(performance.now() - start) })
      } else frame = requestAnimationFrame(sample)
    }
    const stop = bridge.onSessionRestarted((tab, data) => {
      if (eventMs !== undefined || tab !== id || data.effort !== next.effort || data.model !== next.model) return
      eventMs = Math.ceil(performance.now() - start)
      frame = requestAnimationFrame(sample)
    })
    const timer = setTimeout(() => done({ eventMs }), 30000)
    try { bridge.changeEffort(id, next.effort) } catch { done({}) }
  })
}

async function catalogue(page, id, target) {
  return page.evaluate(({ id, target }) => new Promise(resolve => {
    const bridge = window.kaminBridge
    const done = value => { clearTimeout(timer); stop(); resolve(value) }
    const stop = bridge.onEngineModels((tab, data) => {
      if (tab !== id || data.engine !== target.engine) return
      const entry = data.models.find(m =>
        [m.id, m.model, ...Object.values(m.efforts ?? {})].includes(target.model))
      if (entry?.displayName?.trim()) done({ reasoningEfforts: entry.reasoningEfforts, efforts: entry.efforts })
    })
    const timer = setTimeout(() => done(null), 10000)
    bridge.requestEngineModels(id, target.engine)
  }), { id, target })
}

export async function verifyEffort(page, id, target, nonce, reply, metrics) {
  const current = async () => (await raw(page, 'listTabs')).find(t => t.id === id)
  // complete() already verified the reply. Claude records a versioned ID
  // for a short alias, while the host keeps the original selection.
  const entry = await catalogue(page, id, { engine: target.engine, model: reply.model })
  check(entry, 'EFFORT_CATALOGUE')
  const initial = await current()
  check(initial?.engine === target.engine && initial.model === target.model, 'EFFORT_INITIAL_MODEL')
  const cycle = effortCycle(entry, initial)
  if (!cycle.length) return false
  for (const next of cycle) {
    const started = performance.now()
    const { eventMs, readyMs } = await page.evaluate(measureEffort, { id, next })
    check(eventMs !== undefined, 'EFFORT_EVENT')
    const expected = { engine: target.engine, ...next }
    const blocker = async () => effortBlocker(await current(), expected, await page.evaluate(id => {
      const s = window.bridgeCmd.state()
      return { bound: s.activeTabId === id && s.boundTabId === id, busy: s.busy, promptReady: s.promptReady,
        connectionStatus: s.connectionStatus, queued: s.queued, settling: s.settling, working: s.working }
    }, id))
    if (readyMs === undefined) throw new CheckFailure(await blocker() ?? 'EFFORT_INPUT')
    const deadline = performance.now() + 30_000
    try {
      await poll(async () => !await blocker(), { code: 'EFFORT_HOST' })
    } catch (error) {
      if (error.code !== 'EFFORT_HOST') throw error
      throw new CheckFailure(await blocker() ?? 'EFFORT_HOST')
    }
    const hostVerifiedMs = Math.round(performance.now() - started)
    const verifyReplay = async () => {
      const replay = await transcript(page, nonce)
      complete(replay, { baseline: reply.ids, target })
      check(replay.answers === 1, 'EFFORT_DUPLICATE')
      return Math.round(performance.now() - started)
    }
    // Keep the deliberate idle observation window out of replay latency.
    const sample = { engine: target.engine, eventMs, readyMs, hostVerifiedMs, replayMs: await verifyReplay() }
    // Variant changes run a command in the interactive CLI. An old ready
    // frame can precede a busy interval. Require stable idle before restoring.
    if (entry.efforts) {
      const remaining = Math.floor(deadline - performance.now())
      check(remaining > 0, 'EFFORT_UNSTABLE')
      const idle = await page.evaluate(timeoutMs => window.bridgeCmd.waitForIdle({ timeoutMs })
        .then(() => true, () => false), remaining)
      const reason = await blocker()
      check(idle && !reason, reason ?? 'EFFORT_UNSTABLE')
      sample.stableVerifiedMs = await verifyReplay()
    }
    ;(metrics.effortSwitchMs ??= []).push(sample)
  }
  return true
}
