import { HOOK_OUTPUT_DRAIN_MS } from '@kamin/bridge-host/hook-process'
import type { RegisteredHook } from './types'

// The client starts the command timer after spawn and stops it on exit.
// Keep the outer watchdogs in order: pipes can still be draining after
// exit, and the request, host setup and reply also take time.
const TRANSPORT_MS = 500

export function startupReceiptMs(hook: RegisteredHook): number {
  return hook.event === 'SessionStart' && hook.effectiveHost === 'local' && hook.handler.type === 'command'
    ? HOOK_OUTPUT_DRAIN_MS + TRANSPORT_MS
    : 0
}

/** The native CLI times the wrapper process, including its own startup
 *  and HTTP exchange. The registered command keeps its original timeout. */
export function relayTimeoutSeconds(hook: RegisteredHook): number | undefined {
  const seconds = hook.handler.timeout
  const receipt = startupReceiptMs(hook)
  return seconds !== undefined && receipt ? Math.ceil(seconds + (receipt + TRANSPORT_MS) / 1000) : seconds
}
