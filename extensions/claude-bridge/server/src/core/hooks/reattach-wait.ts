import type { WebSocket as WS } from 'ws'
import { registeredTimers } from '../utils/registered-timers'
import { runtimeCounter } from '../utils/runtime-counters'

const { setTimeout, clearTimeout } = registeredTimers('core.hooks.reattach-wait')
export const LOCAL_HOOK_CLIENT_WAIT_MS = 60_000
export type ClientWsSource = WS | null | (() => WS | null)
export const absentClientReported = new Set<string>()
export const reattachGivenUp = new Set<string>()
const waits = new Map<string, Set<() => void>>()
runtimeCounter('hookReattachWaits', () => [...waits.values()].reduce((sum, group) => sum + group.size, 0))
runtimeCounter('hookAbsentClients', () => absentClientReported.size)
runtimeCounter('hookReattachGivenUp', () => reattachGivenUp.size)

export function openClientWs(source: ClientWsSource): WS | null {
  const ws = typeof source === 'function' ? source() : source
  return ws?.readyState === 1 ? ws : null
}

/** Undefined means teardown, distinct from an exhausted reattach window. */
export function waitForReattach(
  sessionId: string,
  source: ClientWsSource,
  limitMs: number,
): Promise<WS | null | undefined> {
  if (typeof source !== 'function' || reattachGivenUp.has(sessionId)) return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + Math.min(LOCAL_HOOK_CLIENT_WAIT_MS, limitMs)
    const group = waits.get(sessionId) ?? new Set<() => void>()
    waits.set(sessionId, group)
    let timer: ReturnType<typeof setTimeout>
    const release = () => {
      clearTimeout(timer)
      group.delete(cancel)
      if (!group.size) waits.delete(sessionId)
    }
    const cancel = () => {
      release()
      resolve(undefined)
    }
    group.add(cancel)
    const schedule = () => setTimeout(poll, Math.min(100, Math.max(0, deadline - Date.now())))
    const poll = () => {
      try {
        const ws = openClientWs(source)
        if (ws || Date.now() >= deadline) {
          if (!ws && limitMs >= LOCAL_HOOK_CLIENT_WAIT_MS) reattachGivenUp.add(sessionId)
          release()
          resolve(ws)
        } else timer = schedule()
      } catch (error) {
        release()
        reject(error)
      }
    }
    timer = schedule()
  })
}

export function cancelReattachWaits(sessionId: string): void {
  for (const cancel of waits.get(sessionId) ?? []) cancel()
  absentClientReported.delete(sessionId)
  reattachGivenUp.delete(sessionId)
}
