import assert from 'node:assert/strict'
import { once, type EventEmitter } from 'node:events'
import type { WebSocket } from 'ws'

/** How long one step may wait for its frame. A step takes well under 0.2 s on
 *  an idle machine; a loaded CI runner (Windows, runtime child processes
 *  starting) has taken over 5 s for a tab's session:create, so the budget is
 *  about load, not speed. The test's own --test-timeout still bounds the run. */
export const FRAME_WAIT_MS = 20_000

/** The first frame matching `predicate`, waiting up to FRAME_WAIT_MS. A timeout
 *  names `label` and the time waited, so a CI failure says which step stalled. */
export async function waitFrame(frames: any[], events: EventEmitter, predicate: (value: any) => boolean, label = 'frame') {
  const started = Date.now()
  const signal = AbortSignal.timeout(FRAME_WAIT_MS)
  while (true) {
    const result = frames.find(predicate)
    if (result) return result
    try {
      await once(events, 'frame', { signal })
    } catch (error) {
      throw new Error(`Timed out waiting for ${label} after ${Date.now() - started} ms`, { cause: error })
    }
  }
}

export async function assertTitleRegeneration(
  socket: WebSocket,
  invoke: (channel: string) => Promise<any>,
  upstreamFrames: any[],
  upstreamEvents: EventEmitter,
): Promise<void> {
  // Same header action and shared handler as the desktop webview, without
  // loading native SessionsBridge. Malformed/stale tabs must not reach the CLI.
  const activeTab = (await invoke('tab:get-active')).result
  for (const tabId of [null, {}, 'missing-tab', activeTab]) {
    socket.send(JSON.stringify({ kind: 'send', channel: 'bridge:regenerate-title', args: [tabId] }))
  }
  await waitFrame(upstreamFrames, upstreamEvents, frame => frame.type === 'session:submitText' && frame.data === '/rename')
  await invoke('get-version') // Ordered ingress barrier after the header action.
  assert.equal(upstreamFrames.filter(frame => frame.type === 'session:submitText' && frame.data === '/rename').length, 1)
}
