// Send/queue/stop logic extracted from InputBar.tsx (Sprint 5 / Stage E1).
// Owns the bridge path for shipping a textarea's contents to the active PTY
// tab. The server serializes Ctrl+U → bracketed paste → Enter; this layer owns
// the optimistic promptReady flip so Send transitions to Stop immediately.

import type { KaminBridgeApi } from '../../../shared/types'
import { pendingAttachments as attachSignal } from '../../signals/ui'
import { activeSelectionByTab, attachActiveFile } from '../../signals/file-viewer'
import { activeTabId } from '../../signals/tabs'
import { abortStreamingForTab } from '../../signals/jsonl'
import { sendMessageToTab } from '../../lib/send-message'
import type { WorkspaceDraft } from '../../../shared/workspace-draft'

export interface TabSendHandle {
  captureContext: (tabId: string) => Promise<string>
  buildMessage: (textarea: HTMLTextAreaElement | null, draft?: WorkspaceDraft, tabId?: string, context?: Promise<string>) => Promise<string | null>
  sendToTerminal: (tabId: string, message: string) => void
  stop: (tabId: string) => void
  clearInput: (textarea: HTMLTextAreaElement | null) => void
}

export function useTabSend(bridge: KaminBridgeApi): TabSendHandle {
  async function captureContext(tabId: string): Promise<string> {
    const selection = activeSelectionByTab.peek().get(tabId)
    const fallback = selection && { ...selection }
    // When the auto-attach switch is on, append a single fenced JSON
    // block describing the editor context. The semantics of the
    // `editor-context` tag — what each field means and how the agent
    // should treat it — are documented once in the per-session
    // CLAUDE.md (see BRIDGE_DEFAULT_CLAUDE_MD), so we don't need a
    // per-message header anymore.
    let fileContext = ''
    if (attachActiveFile.value) {
      const sel = await bridge.getEditorSelection() ?? fallback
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

  async function buildMessage(el: HTMLTextAreaElement | null, draft?: WorkspaceDraft, target?: string, context?: Promise<string>): Promise<string | null> {
    if (!el && !draft) return null
    const text = draft?.text ?? el!.value
    const attachments = draft?.attachments ?? attachSignal.value
    const tabId = target ?? activeTabId.peek()
    const fileContext = await (context ?? (tabId ? captureContext(tabId) : Promise.resolve('')))
    const trimmed = text.trim()
    if (!trimmed && !fileContext && attachments.length === 0) return null
    const imagePaths = attachments.length > 0 ? '\n' + attachments.map(a => a.path).join('\n') : ''
    if (!trimmed && fileContext) return fileContext.trimStart() + imagePaths
    return text + fileContext + imagePaths
  }

  function clearInput(el: HTMLTextAreaElement | null): void {
    if (el) {
      el.value = ''
      el.style.height = 'auto'
    }
    attachSignal.value = []
  }

  function sendToTerminal(tabId: string, message: string): void {
    sendMessageToTab(bridge, tabId, message)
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

  return { captureContext, buildMessage, sendToTerminal, stop, clearInput }
}
