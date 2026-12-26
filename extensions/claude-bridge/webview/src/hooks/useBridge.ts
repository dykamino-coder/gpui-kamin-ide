import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

// What the page keeps on `window`: the host's API, handles its components use
// across roots, and one probe read from outside.
declare global {
  interface Window {
    kaminBridge: KaminBridgeApi
    /** Moves the chat to its end (useChatScrollPin). */
    __scrollChatToBottom?: (opts?: { onlyIfPinned?: boolean }) => void
    /** Why the chat's loading cover is shown, for the shell's wvjs probe (JsonlViewer). */
    __coverDiag?: Record<string, unknown>
  }
}

export function useBridge(): KaminBridgeApi {
  return window.kaminBridge
}
