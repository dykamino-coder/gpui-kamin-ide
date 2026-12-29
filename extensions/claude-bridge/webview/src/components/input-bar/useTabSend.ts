// Send/queue/stop logic of the input bar.
// Owns the bridge path for shipping a textarea's contents to the active PTY
// tab. The server serializes Ctrl+U → bracketed paste → Enter; this layer owns
// the optimistic promptReady flip so Send transitions to Stop immediately.

import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { pendingAttachments as attachSignal } from '../../signals/ui'
import { hasSubmissionContent } from '@kamin/bridge-submissions'
import { activeSelectionByTab, attachActiveFile, hostEditorSelection } from '../../signals/file-viewer'
import { activeTabId } from '../../signals/tabs'
import { abortStreamingForTab } from '../../signals/jsonl'
import { showChatEnd } from '../../lib/open-segment'
import { sendMessageToTab, rememberOriginal } from '../../lib/send-message'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

export interface TabSendHandle {
  buildMessage: (textarea: HTMLTextAreaElement | null, draft?: WorkspaceDraft, target?: string) => string | null
  hasContent: (text: string) => boolean
  sendToTerminal: (tabId: string, message: string, steer?: boolean) => void
  stop: (tabId: string) => void
}

export function useTabSend(bridge: KaminBridgeApi): TabSendHandle {
  function captureContext(tabId: string): string {
    const selection = hostEditorSelection.peek() ?? activeSelectionByTab.peek().get(tabId)
    // When the auto-attach switch is on, append a single fenced JSON
    // block describing the editor context. The semantics of the
    // `editor-context` tag — what each field means and how the agent
    // should treat it — are documented once in the per-session
    // CLAUDE.md (see BRIDGE_DEFAULT_CLAUDE_MD), so we don't need a
    // per-message header anymore.
    let fileContext = ''
    if (attachActiveFile.value) {
      const sel = selection
      if (sel) {
        const payload = {
          openedFile: sel.path,
          selectedRange:
            sel.startLine === sel.endLine
              ? { line: sel.startLine }
              : { startLine: sel.startLine, endLine: sel.endLine },
          textInSelectedRange: sel.text || null,
        }
        fileContext = '\n\n```json editor-context\n' + JSON.stringify(payload, null, 2) + '\n```'
      }
    }
    return fileContext
  }

  function buildMessage(el: HTMLTextAreaElement | null, draft?: WorkspaceDraft, target?: string): string | null {
    if (!el && !draft) return null
    const text = draft?.text ?? el!.value
    const attachments = draft?.attachments ?? attachSignal.value
    const tabId = target ?? activeTabId.peek()
    const fileContext = tabId ? captureContext(tabId) : ''
    const trimmed = text.trim()
    if (!fileContext && !hasSubmissionContent(text, attachments.length)) return null
    const imagePaths = attachments.length > 0 ? '\n' + attachments.map(a => a.path).join('\n') : ''
    const message = !trimmed && fileContext ? fileContext.trimStart() + imagePaths : text + fileContext + imagePaths
    if (tabId) rememberOriginal(tabId, message, { text, attachments })
    return message
  }

  function sendToTerminal(tabId: string, message: string, steer = false): void {
    sendMessageToTab(bridge, tabId, message, steer)
    if (tabId === activeTabId.peek()) showChatEnd(bridge)
  }

  function stop(tabId: string): void {
    // Freeze the chat's streamed answer at the current text FIRST (gates future
    // stream frames locally).
    abortStreamingForTab(tabId)
    // Then interrupt for real: the server aborts the in-flight upstream Anthropic
    // response (so the stream stops NOW instead of flushing to completion) AND
    // SIGINTs the CLI to end the turn. Do NOT also send \x03 here — that would
    // deliver SIGINT twice, and a second cancel signal can pop the input queue.
    bridge.interruptSession(tabId)
  }

  /** The composer's text with its pending attachments is sendable (submission contract). */
  function hasContent(text: string): boolean {
    return hasSubmissionContent(text, attachSignal.value.length)
  }

  return { buildMessage, hasContent, sendToTerminal, stop }
}
