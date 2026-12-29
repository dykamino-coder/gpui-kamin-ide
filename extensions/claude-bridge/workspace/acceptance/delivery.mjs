import { randomUUID } from 'node:crypto'
import { complete, transcript } from './browser.mjs'
import { check } from './report.mjs'
import { poll } from './resources.mjs'

// Only the disposable client's host journal can prove settlement before any
// renderer reconnects. Return a fixed verdict, never prompts or receipt IDs.
async function journalState(owned, tab, id) {
  return owned.exec(`
    const fs = require('node:fs')
    const { tab, id } = JSON.parse(fs.readFileSync(0, 'utf8'))
    const data = JSON.parse(fs.readFileSync(process.env.WORKSPACE_STORAGE + '/workspace-submissions-v2.json', 'utf8'))
    const rows = data.submissions.filter(row => row.tabId === tab && row.receipt.id === id)
    const r = rows[0]?.receipt
    const done = r?.committed || r?.fallbackQueue?.consumed
    process.stdout.write(rows.length !== 1 ? 'missing' : r.rejected || r.state === 'cancelled' ? 'rejected' :
      done ? 'settled' : r.state === 'queued' ? 'queued' : 'pending')
  `, JSON.stringify({ tab, id }))
}

export async function queueFollowUp(page, owned, tab, marker) {
  const id = randomUUID()
  await page.evaluate(({ tab, id, marker }) => {
    window.kaminBridge.submitText(tab, 'Reply with exactly ' + marker + ':ok.', id)
  }, { tab, id, marker })
  await poll(async () => (await journalState(owned, tab, id)) === 'queued', { timeout: 6000, code: 'QUEUE_INITIAL' })
  return async () => {
    await poll(async () => {
      const state = await journalState(owned, tab, id)
      check(state !== 'rejected', 'QUEUE_REFUSED')
      return state === 'settled'
    }, { timeout: 120_000, code: 'QUEUE_OFFLINE' })
  }
}

export function verifyDelivery(a, b, baseline) {
  complete(a, { baseline, code: 'DELIVERY_FIRST' })
  complete(b, { baseline, code: 'DELIVERY_SECOND' })
  check(a.answers === 1 && b.answers === 1, 'DELIVERY_REPLY_COUNT')
  check(a.ids.length > baseline.length && a.ids.length === b.ids.length &&
    a.ids.every((id, i) => id === b.ids[i]), 'DELIVERY_ORDER')
}

// Submit the same identity from independent pages. Both must see the host's
// original receipt and the same single turn, even when the send is retried.
export async function verifyRetry(first, second, tab, baseline) {
  const marker = 'acceptance-' + randomUUID()
  const request = { tab, id: randomUUID(), text: 'Reply with exactly ' + marker + ':ok.' }
  const pages = [first, second]
  try {
    await Promise.all(pages.map(page => page.evaluate(({ tab, id, text }) => {
      const observed = window.__retry = { queued: false, settled: false, rejected: false }
      observed.stop = window.kaminBridge.onSubmission((source, update) => {
        if (source !== tab || update.id !== id) return
        observed.queued ||= update.state === 'queued' && update.preview === text && !update.truncated
        observed.settled ||= !!(update.committed || update.fallbackQueue?.consumed)
        observed.rejected ||= !!update.rejected
      })
    }, request)))
    await Promise.all(pages.map(page => page.evaluate(({ tab, id, text }) =>
      window.kaminBridge.submitText(tab, text, id), request)))
    await Promise.all(pages.map(async page => {
      await poll(() => page.evaluate(() => window.__retry.queued), { code: 'DELIVERY_RECEIPT' })
      check(await page.evaluate(async ({ tab, id, text }) =>
        (await window.kaminBridge.submissionDraft(tab, id))?.text === text, request), 'DELIVERY_TEXT')
      await poll(() => page.evaluate(() => window.__retry.settled), { timeout: 120_000, code: 'DELIVERY_SETTLEMENT' })
      await page.evaluate(() => window.bridgeCmd.waitForIdle({ timeoutMs: 120_000 }))
      check(await page.evaluate(() => !window.__retry.rejected), 'DELIVERY_REJECTED')
    }))
    verifyDelivery(await transcript(first, marker), await transcript(second, marker), baseline)
    return 'two-page-submission-retry'
  } finally {
    await Promise.all(pages.map(page => page.evaluate(() => {
      window.__retry?.stop?.()
      delete window.__retry
    }).catch(() => {})))
  }
}
