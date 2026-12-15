import { complete, heap, raw, ready, selectKnownTab, transcript, used } from './browser.mjs'
import { check, CheckFailure } from './report.mjs'

export async function waitForRenderedReply(page, text, timeout = 30_000) {
  const latest = page.locator('.jsonl-entry-assistant').filter({ hasText: text }).last()
  await latest.waitFor({ state: 'visible', timeout })
  await latest.evaluate(element => new Promise((resolve, reject) => {
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      clearTimeout(timer)
      observer.disconnect()
      resolve()
    })
    const timer = setTimeout(() => {
      observer.disconnect()
      reject(new Error('Newest record outside viewport'))
    }, 5000)
    observer.observe(element)
  }))
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
}

// No renderer exists while detached. Sample the actual workspace process
// behind tini, not the short-lived node process running the probe.
export async function hostRss(owned) {
  const bytes = Number(await owned.exec(String.raw`
const fs = require('node:fs')
const children = fs.readFileSync('/proc/1/task/1/children', 'utf8').trim().split(/\s+/)
const pid = children.find(id => fs.readFileSync('/proc/' + id + '/cmdline', 'utf8').split('\0')[1] === 'dist/cli.cjs')
const status = fs.readFileSync('/proc/' + pid + '/status', 'utf8')
process.stdout.write(String(Number(status.match(/^VmRSS:\s+(\d+) kB/m)[1]) * 1024))
`))
  check(Number.isSafeInteger(bytes) && bytes > 0, 'HOST_RSS')
  return bytes
}

export function validateRetention({ startup, during, reopens }) {
  check(reopens.length === 5, 'REATTACH_SAMPLE_COUNT')
  const heaps = reopens.map(sample => sample.usedBytes)
  check([startup, during, ...heaps].every(n => Number.isSafeInteger(n) && n > 0 && n < 128 * 1024 ** 2), 'PAGE_HEAP')
  check(Math.max(...heaps) - Math.min(...heaps) <= 16 * 1024 ** 2, 'REATTACH_HEAP_SPREAD')
  check(reopens.every(s => Number.isFinite(s.renderedMs) && s.renderedMs >= s.projectedMs && s.projectedMs > 0 &&
    Number.isFinite(s.visibleMs) && s.visibleMs > 0 && s.visibleMs <= s.renderedMs),
    'REATTACH_TIMINGS')
}

// The first reopen may include waiting for the model to finish. Later
// samples measure an idle conversation with exactly the same transcript.
export async function verifyReopens(state, tab, before, nonce, baseline, measurements, followUp) {
  const { context, owned } = state
  let ids
  for (let cycle = 0; cycle < 5; cycle++) {
    if (cycle) await state.page.close()
    check(context.pages().length === 0, 'REATTACH_OPEN_VIEW')
    const start = performance.now()
    const page = state.page = await context.newPage()
    await ready(page, owned.origin)
    check((await raw(page, 'listTabs')).some(t => t.id === tab), 'SNAPSHOT')
    const project = async () => {
      await selectKnownTab(page, tab)
      if (!cycle) {
        try { await page.evaluate(() => window.bridgeCmd.waitForIdle({ timeoutMs: 120_000 })) }
        catch { throw new CheckFailure('SNAPSHOT') }
      }
      const current = await transcript(page, nonce)
      return { current, projectedMs: Math.round(performance.now() - start) }
    }
    const [visibleMs, { current, projectedMs }] = await Promise.all([
      waitForRenderedReply(page, followUp + ':ok', 120_000).then(() => Math.round(performance.now() - start)),
      project(),
    ])
    complete(current, { baseline, code: 'SNAPSHOT' })
    await page.locator('.jsonl-entry-assistant').filter({ hasText: nonce + ':ok' }).last().waitFor({ state: 'visible' })
    used(current, 'Bash')
    complete(await transcript(page, before), { baseline, code: 'SNAPSHOT' })
    ids ??= current.ids
    check(current.ids.length === ids.length && current.ids.every((id, i) => id === ids[i]), 'REATTACH_TRANSCRIPT')
    const queued = await transcript(page, followUp)
    complete(queued, { baseline, code: 'QUEUE_REATTACH' })
    check(queued.answers === 1 && current.answers === 1 && await page.evaluate(() => window.bridgeCmd.state().queued === 0),
      'QUEUE_REPLAY')
    await waitForRenderedReply(page, followUp + ':ok')
    const renderedMs = Math.round(performance.now() - start)
    const { usedBytes } = await heap(context, page)
    measurements.reopens.push({ hostRss: await hostRss(owned), visibleMs, projectedMs, renderedMs, usedBytes, entries: ids.length })
  }
  validateRetention(measurements)
}
