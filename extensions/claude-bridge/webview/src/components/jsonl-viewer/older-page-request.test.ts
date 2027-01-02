// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { reconnectNonce } from '../../signals/connection'
import { olderPageRequest, type OlderPage } from './older-page-request'

afterEach(() => vi.useRealTimers())

function asking() {
  vi.useFakeTimers()
  let answer!: (id: string, page: OlderPage) => void
  const loadOlderPage = vi.fn(), received = vi.fn(), failed = vi.fn()
  const bridge = { loadOlderPage, onOlderPage: (hear: typeof answer) => { answer = hear; return () => {} } }
  const request = olderPageRequest(bridge as never, { tab: 'tab', before: 3000, current: () => true, received, failed })
  request.send()
  return { request, loadOlderPage, received, failed, answer: (page: object) => answer('tab', page as OlderPage) }
}

it('asks again when the connection that took the request was replaced', () => {
  const f = asking()
  vi.advanceTimersByTime(14_000)
  reconnectNonce.value++
  expect(f.loadOlderPage).toHaveBeenCalledTimes(2)
  // The wait for the answer begins again too.
  vi.advanceTimersByTime(14_000)
  expect(f.failed).not.toHaveBeenCalled()
  f.answer({ beforePos: 3000, records: [], nextPos: 0 })
  expect(f.received).toHaveBeenCalledOnce()
})

it('a request that is over asks nothing of the next connection', () => {
  const f = asking()
  f.answer({ beforePos: 3000, records: [], nextPos: 0 })
  reconnectNonce.value++
  const left = asking()
  left.request.cancel()
  reconnectNonce.value++
  expect(f.loadOlderPage).toHaveBeenCalledOnce()
  expect(left.loadOlderPage).toHaveBeenCalledOnce()
})
