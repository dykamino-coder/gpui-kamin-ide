import { installWorkspaceFilePanel } from '../../signals/workspace-file-panel'
import { installEngineSwitch } from '../../signals/engine-switch'
import { activeTabId } from '../../signals/tabs'
import { showToast } from '../../signals/toasts'
import { beginQuestionSnapshot, endQuestionSnapshot, settleQuestion, QUESTION_KINDS } from '../../signals/widgets'
import { clearJsonlEntries } from '../../signals/jsonl'
import { sendToWorkspaceHost, vscodeApi } from '../../lib/webview-api'
import type { ListenerPage } from './page'
import { consolesMissed } from './terminal'

/** The browser workspace's snapshots, answers and files. */
export function listenToWorkspace({ bridge }: ListenerPage): () => void {
  const browserWorkspace = !!vscodeApi.onHostMessage

  let shownRecovery = ''

  const unsubWorkspaceSnapshot = vscodeApi.onHostMessage?.((frame: unknown) => {
    const event = frame as { kind?: string; channel?: string; args?: unknown[] } | null
    if (event?.kind !== 'event') return
    if (event.channel === 'workspace:snapshot-end') return endQuestionSnapshot()
    if (event.channel !== 'workspace:snapshot-start') return
    beginQuestionSnapshot()
    // This page is new or its socket was lost: console output went by without it.
    consolesMissed()
    const active = event.args?.[1]
    const recovery = event.args?.[2] as { skipped: number; reasons: Record<string, number>; notices: string[] } | undefined
    if (recovery && (recovery.skipped > 0 || recovery.notices?.length)) {
      const message = [
        ...(recovery.skipped > 0 ? [`${recovery.skipped} tabs were not restored.`,
          ...Object.entries(recovery.reasons).map(([reason, count]) => `${count}: ${reason}`)] : []),
        ...recovery.notices,
      ].join('\n')
      if (message !== shownRecovery) {
        shownRecovery = message
        showToast({ type: 'error', title: 'Workspace session recovery', message, duration: 0 })
      }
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
    settleQuestion(typeof tabId === 'string' ? tabId : undefined, requestId,
      typeof channel === 'string' ? QUESTION_KINDS[channel] : undefined)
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
