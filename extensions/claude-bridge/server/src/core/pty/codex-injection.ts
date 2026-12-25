import type { CodexHost } from '../codex/codex-host'
import { JsonRpcError, JsonRpcTimeoutError, METHOD_NOT_FOUND } from '../codex/jsonrpc'
import type { ContinuationOutcome, NativeDeliveryTimings } from '../conversation/continuation'
import { codexReceipts } from './codex-receipts'

/** Native delivery is one RPC. Dispatch includes encoding and queuing on stdin.
 * The reply can wait for Codex startup, network prewarming and persistence.
 * A timed-out write may already have succeeded, so measure recovery separately. */
export async function injectMissing(
  host: CodexHost,
  nativeId: string,
  injected: readonly { id?: string }[],
  preparedFrom: number,
  timings?: NativeDeliveryTimings,
): Promise<ContinuationOutcome> {
  let previous = preparedFrom
  const mark = (phase: keyof NativeDeliveryTimings) => {
    if (!timings) return
    const now = Math.round(performance.now())
    const elapsed = now - previous
    previous = now
    timings[phase] = (timings[phase] ?? 0) + elapsed
    if (phase === 'nativeDispatchMs' || phase === 'nativeAckMs' || phase === 'nativeRecoveryMs')
      timings.nativeWriteMs = (timings.nativeWriteMs ?? 0) + elapsed
  }
  mark('nativePrepareMs')
  if (!injected.length) return { kind: 'delivered' }
  const read = await host.rpc.request<{ thread: { path: string | null } }>('thread/read', {
    threadId: nativeId,
    includeTurns: false,
  })
  mark('nativeReadMs')
  const receipts = read.thread.path ? await codexReceipts.read(read.thread.path) : new Set<string>()
  const missing = injected.filter((item) => !receipts.has(item.id!))
  mark('nativeIndexMs')
  if (!missing.length) return { kind: 'delivered' }
  try {
    const reply = host.rpc.request('thread/inject_items', { threadId: nativeId, items: missing })
    mark('nativeDispatchMs')
    try {
      await reply
    } finally {
      mark('nativeAckMs')
    }
  } catch (err) {
    // Older app-servers lack this capability. A refused or failed write on a
    // capable server is different: it must keep the current engine running.
    if (err instanceof JsonRpcError && err.code === METHOD_NOT_FOUND)
      return { kind: 'fallback', reason: 'no_native_sync' }
    if (err instanceof JsonRpcTimeoutError) {
      // The rollout may have flushed before the 30s RPC response timed out.
      // Re-check durable receipts so we never fail or duplicate an accepted write.
      try {
        const after = await host.rpc
          .request<{ thread: { path: string | null } }>('thread/read', { threadId: nativeId, includeTurns: false })
          .catch(() => null)
        const rolloutPath = after?.thread.path ?? read.thread.path
        if (rolloutPath) {
          const confirmed = await codexReceipts.read(rolloutPath).catch(() => null)
          if (confirmed && injected.every((item) => confirmed.has(item.id!))) return { kind: 'delivered' }
        }
      } finally {
        mark('nativeRecoveryMs')
      }
    }
    throw err
  }
  return { kind: 'delivered' }
}
