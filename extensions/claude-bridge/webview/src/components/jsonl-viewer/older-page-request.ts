//! One older-page request shared by scroll-up and a mounted gap.
import { matchesRange, type HistoryRange } from '@kamin/bridge-contracts/history-range'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { pageStart } from './fill-viewport'

type Page = Parameters<Parameters<KaminBridgeApi['onOlderPage']>[0]>[1]
const PAGE_SIZE = 400
const TIMEOUT_MS = 15_000
const RETRY_MS = 1500

interface Request {
  tab: string
  before: number
  range?: HistoryRange
  current: () => boolean
  received: (page: Page) => void
  failed: (reason: 'timeout' | 'unavailable') => void
}

/** Register before sending: even a local mirror may reply synchronously.
 * A single unavailable reply can mean the connection is still coming up.
 * Keep the cursor reserved during the delay, but let a gesture retry sooner. */
export function olderPageRequest(bridge: KaminBridgeApi, request: Request) {
  const { tab, before, range, current } = request
  let timer: number | undefined
  let state: 'idle' | 'waiting' | 'delayed' | 'done' = 'idle'
  let retried = false

  function cancel() {
    if (state === 'done') return
    state = 'done'
    window.clearTimeout(timer)
    stop()
  }

  function send() {
    if (state !== 'idle' && state !== 'delayed') return
    if (!current()) return cancel()
    window.clearTimeout(timer)
    state = 'waiting'
    timer = window.setTimeout(() => {
      cancel()
      if (current()) request.failed('timeout')
    }, TIMEOUT_MS)
    bridge.loadOlderPage(tab, before, PAGE_SIZE, range)
  }

  const stop = bridge.onOlderPage((id, page) => {
    if (state !== 'waiting' || id !== tab || page.beforePos !== before || !matchesRange(range, page)) return
    if (!current()) return cancel()
    if (page.unavailable && !retried) {
      retried = true
      state = 'delayed'
      window.clearTimeout(timer)
      timer = window.setTimeout(send, RETRY_MS)
      return
    }
    cancel()
    if (page.unavailable) request.failed('unavailable')
    else request.received({ ...page, nextPos: pageStart(page, before) })
  })

  return { send, cancel, active: () => state !== 'done' }
}
