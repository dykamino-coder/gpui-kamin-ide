import type { JSX } from 'preact'
import type { TabInfo } from '@kamin/bridge-contracts/types'
import { RESUME_NOT_FOUND } from '@kamin/bridge-client/transcript'
import { useBridge } from '../../hooks/useBridge'
import { SESSION_LIMIT_NOTICE, waitingForSessionSlot } from '../../lib/session-admission'
import { startRefusal, type EngineRefusal } from '../../signals/engine-refusal'
import { ConnectionErrorNotice } from './ConnectionErrorNotice'
import { KeptRefusalNotice } from './KeptRefusalNotice'
import { ResumeNotFoundNotice } from './ResumeNotFoundNotice'

/** What stands between the chat and its next message, above the prompt. */
export function ComposerNotices({ tabId, tab, refusal, wake, input }: {
  tabId: string
  tab: TabInfo | undefined
  refusal: EngineRefusal | null
  /** Starts a restored chat that is not connected yet. */
  wake: () => void
  /** The prompt's text now. */
  input: () => string
}): JSX.Element {
  const bridge = useBridge()
  const failed = tab?.status === 'error' && !!tab.error && !(tab.resumeNotFound && tab.error === RESUME_NOT_FOUND)
  const connects = !refusal && (tab?.status === 'connected' || tab?.status === 'connecting')
  function retry({ id, dormant, manuallyDisconnected }: TabInfo): void {
    if (dormant) wake()
    // A running chat needs no new start, only the sign-in state.
    else if (refusal && !startRefusal(tab) && !manuallyDisconnected) bridge.requestEngineModels?.(id, refusal.engine, true)
    else bridge.retryStoredConversation(id)
  }
  return (
    <>
      {tab?.resumeNotFound && (
        <ResumeNotFoundNotice
          onNew={() => bridge.chooseNewConversation(tabId)}
          onRetry={() => bridge.retryStoredConversation(tabId)}
        />
      )}
      {waitingForSessionSlot(tab) && (
        <div role="status" class="session-limit-notice">
          <strong>Session limit reached.</strong> {SESSION_LIMIT_NOTICE}
        </div>
      )}
      <KeptRefusalNotice bridge={bridge} tabId={tabId} input={input} />
      {tab && (refusal || failed) && (
        <ConnectionErrorNotice error={tab.error ?? ''} refusal={refusal}
          onRetry={tab.resumeNotFound ? undefined : () => retry(tab)} />
      )}
      {tab?.workspaceSyncWait && connects && (
        <div role="status" class="workspace-sync-notice">
          <strong>{tab.workspaceSyncWait}</strong> New messages wait for workspace hooks.
        </div>
      )}
    </>
  )
}
