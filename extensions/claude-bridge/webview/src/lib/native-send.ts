// A shell can deliver an Enter to a replacement host before the page has
// heard of it. Only the page knows about Escape and a later edit. A stamped
// Enter belongs to this connection alone. The next connection asks the
// ledger about its identity before the page decides whether to send again.
import type { KaminBridgeApi, TabInfo } from '@kamin/bridge-contracts/types'

let posting: { id: string; authority: string } | undefined

export function submitFromPage(bridge: KaminBridgeApi, tab: TabInfo | undefined,
  ...args: Parameters<KaminBridgeApi['submitText']>): void {
  const prior = posting
  const id = args[2]
  posting = id && tab?.connectionAuthority ? { id, authority: tab.connectionAuthority } : undefined
  try { bridge.submitText(...args) }
  finally { posting = prior }
}

export function stampEnter(message: unknown): unknown {
  const frame = message as { channel?: string; args?: unknown[] } | null
  if (!posting || frame?.channel !== 'pty-submit-text' || frame.args?.[2] !== posting.id) return message
  return { ...frame, nativeAuthority: posting.authority }
}
