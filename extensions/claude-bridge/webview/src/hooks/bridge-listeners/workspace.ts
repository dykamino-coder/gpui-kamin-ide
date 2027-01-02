import { askHost } from '../../lib/page-shown'
import { installEngineSwitch } from '../../signals/engine-switch'
import { activeTabId, pendingPick } from '../../signals/tabs'
import { chatInView } from '../../signals/chat-in-view'
import { sessionNames } from '../../signals/session-names'
import { showToast } from '../../signals/toasts'
import { beginQuestionSnapshot, cardTab, endQuestionSnapshot, settleQuestion, QUESTION_KINDS } from '../../signals/widgets'
import { returnLeft, returnTyped } from '../../lib/question-leave'
import { replaceTranscript } from '../../signals/jsonl'
import { endUnanswered } from '../../signals/transcript-replacement'
import { sendToWorkspaceHost, vscodeApi } from '../../lib/webview-api'
import type { ListenerPage } from './page'
import { recoveryMessage, type WorkspaceRecovery } from './recovery-message'
import { consolesMissed } from './terminal'
import { storeRows } from './transcript'

/** The browser workspace's snapshots and answers. */
export function listenToWorkspace({ bridge, role }: ListenerPage): () => void {
  const browserWorkspace = !!vscodeApi.onHostMessage

  let toldRecovery = ''
  let hasSnapshot = false
  let snapshotOf: string | undefined
  let recovery: WorkspaceRecovery | undefined
  /** Said once: the chats have their names and the open one is known by now. */
  function tellRecovery(): void {
    const report = JSON.stringify(recovery)
    if (!recovery || report === toldRecovery) return
    toldRecovery = report
    const shown = chatInView.peek() ? activeTabId.peek() : null
    const message = recoveryMessage(recovery, shown ?? undefined, chat => sessionNames.peek().get(chat))
    if (message) showToast({ type: 'error', title: 'Not everything was opened again', message, duration: 0 })
  }
  const unsubWorkspaceSnapshot = vscodeApi.onHostMessage?.((frame: unknown) => {
    const event = frame as { kind?: string; channel?: string; args?: unknown[] } | null
    if (event?.kind !== 'event') return
    if (event.channel === 'workspace:recovery') {
      // A page that has not its first snapshot yet gets it with that one.
      if (!hasSnapshot) return
      recovery = event.args?.[0] as WorkspaceRecovery
      return tellRecovery()
    }
    if (event.channel === 'workspace:snapshot-end') {
      if (snapshotOf) endUnanswered(snapshotOf)
      hasSnapshot = true
      tellRecovery()
      endQuestionSnapshot(card => returnTyped(cardTab(card), card.type, card.requestId))
      return returnLeft()
    }
    if (event.channel !== 'workspace:snapshot-start') return
    beginQuestionSnapshot()
    // This page is new or its socket was lost: console output went by without it.
    consolesMissed()
    const active = event.args?.[1]
    recovery = event.args?.[2] as WorkspaceRecovery | undefined
    pendingPick.value = null
    snapshotOf = typeof active === 'string' ? active : undefined
    if (snapshotOf) {
      const tab = snapshotOf
      // Also a chat whose own connection came back asks for a snapshot: its rows
      // stay on the screen until the ones of the snapshot are here.
      replaceTranscript(tab, rows => { if (rows.length) storeRows(role, tab, rows) }, true)
    }
    activeTabId.value = snapshotOf ?? null
  }) ?? (() => {})

  const unsubWorkspaceQuestion = vscodeApi.onHostMessage?.((frame: unknown) => {
    const event = frame as { kind?: string; channel?: string; args?: unknown[] } | null
    if (event?.kind !== 'event' || event.channel !== 'workspace:question-resolved') return
    const [requestId, tabId, channel] = (event.args ?? []) as [unknown, unknown, unknown]
    if (typeof requestId !== 'string') return
    // An older host names only the id; a current one also names the tab and kind.
    const kind = typeof channel === 'string' ? QUESTION_KINDS[channel] : undefined
    // This comes before the receipt of the question's own kind: the card goes here.
    if (typeof tabId === 'string' && kind) returnTyped(tabId, kind, requestId)
    settleQuestion(typeof tabId === 'string' ? tabId : undefined, requestId, kind)
  }) ?? (() => {})

  const unsubEngineSwitch = installEngineSwitch(bridge)

  if (browserWorkspace) askHost(() => sendToWorkspaceHost(vscodeApi, 'workspace:sync'))

  return () => {
    unsubWorkspaceSnapshot()
    unsubWorkspaceQuestion()
    unsubEngineSwitch()
  }
}
