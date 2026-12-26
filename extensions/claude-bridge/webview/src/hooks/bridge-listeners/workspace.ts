import { installWorkspaceFilePanel } from '../../signals/workspace-file-panel'
import { installEngineSwitch } from '../../signals/engine-switch'
import { activeTabId } from '../../signals/tabs'
import { showToast } from '../../signals/toasts'
import { beginQuestionSnapshot, cardTab, endQuestionSnapshot, settleQuestion, QUESTION_KINDS } from '../../signals/widgets'
import { returnTyped } from '../../lib/question-leave'
import { clearJsonlEntries } from '../../signals/jsonl'
import { sendToWorkspaceHost, vscodeApi } from '../../lib/webview-api'
import type { ListenerPage } from './page'
import { recoveryMessage, type WorkspaceRecovery } from './recovery-message'
import { consolesMissed } from './terminal'

/** The browser workspace's snapshots, answers and files. */
export function listenToWorkspace({ bridge }: ListenerPage): () => void {
  const browserWorkspace = !!vscodeApi.onHostMessage

  let shownRecovery = ''

  const unsubWorkspaceSnapshot = vscodeApi.onHostMessage?.((frame: unknown) => {
    const event = frame as { kind?: string; channel?: string; args?: unknown[] } | null
    if (event?.kind !== 'event') return
    if (event.channel === 'workspace:snapshot-end')
      return endQuestionSnapshot(card => returnTyped(cardTab(card), card.type, card.requestId))
    if (event.channel !== 'workspace:snapshot-start') return
    beginQuestionSnapshot()
    // This page is new or its socket was lost: console output went by without it.
    consolesMissed()
    const active = event.args?.[1]
    const recovery = event.args?.[2] as WorkspaceRecovery | undefined
    const message = recovery && recoveryMessage(recovery)
    if (message && message !== shownRecovery) {
      shownRecovery = message
      showToast({ type: 'error', title: 'Not everything was opened again', message, duration: 0 })
    }
    if (typeof active === 'string') {
      clearJsonlEntries(active)
      activeTabId.value = active
    }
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

  const unsubWorkspaceFiles = browserWorkspace ? installWorkspaceFilePanel() : () => {}

  const unsubEngineSwitch = installEngineSwitch(bridge)

  if (browserWorkspace) sendToWorkspaceHost(vscodeApi, 'workspace:sync')

  return () => {
    unsubWorkspaceSnapshot()
    unsubWorkspaceQuestion()
    unsubWorkspaceFiles()
    unsubEngineSwitch()
  }
}
