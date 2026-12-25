// What the page publishes on `window`: handles its own components use across
// roots, and one probe read from outside. `kaminBridge` is in hooks/useBridge.ts.
export interface ConfirmOptions { title: string; bodyHtml: string; confirmLabel?: string; isDanger?: boolean }

declare global {
  interface Window {
    /** Moves the chat to its end (useChatScrollPin). */
    __scrollChatToBottom?: (opts?: { onlyIfPinned?: boolean }) => void
    /** Asks for a confirmation (ConfirmModalHost); absent while no root shows one. */
    __showConfirmModal?: (opts: ConfirmOptions) => Promise<boolean>
    /** Why the chat's loading cover is shown, for the shell's wvjs probe (JsonlViewer). */
    __coverDiag?: Record<string, unknown>
  }
}
