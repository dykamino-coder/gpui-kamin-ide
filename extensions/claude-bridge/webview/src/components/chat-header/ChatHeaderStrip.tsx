import { canShowTurnActivity } from '../../signals/turn-activity'
import type { JSX } from 'preact'
import { useBridge } from '../../hooks/useBridge'
import { isBrowserHost } from '../../lib/webview-api'
import { sessionNames } from '../../signals/session-names'
import { tabs, activeTabId } from '../../signals/tabs'
import { ConnectionStatusBadge } from './ConnectionStatusBadge'
import { lostLink } from '../../signals/lost-link'
import { tabWaiting } from '../../signals/ui'
import { hasPendingQuestion } from '../../signals/widgets'
import { WaitingMark } from '../common/WaitingMark'
import { activePlan } from '../../signals/plan'
import { PlanProgress } from './PlanProgress'
import { SessionMenu } from './SessionMenu'
import { shortFailureLabel } from '@kamin/bridge-contracts/transport-failure'
import { ReconnectButton } from './ReconnectButton'

// Slim telemetry strip above the chat — KaminIDE owns the session tab (title),
// but the per-session context/cost + connection status + connect controls used
// to live in the Bridge ChatHeader and the user wants them back over the chat.
// One row: status dot · context-bar + cost (SessionStats) + plan progress ·
// reconnect / disconnect. Renders nothing when there's no active session.
export function ChatHeaderStrip(): JSX.Element | null {
  const bridge = useBridge()
  const tabId = activeTabId.value
  if (!tabId) return null
  const activeTab = tabs.value.find((t) => t.id === tabId) ?? null
  const status = (activeTab?.status ?? 'disconnected') as 'connected' | 'connecting' | 'disconnected' | 'error'
  const connected = status === 'connected' || status === 'connecting'
  const waiting = canShowTurnActivity.value && (activeTab?.asks || tabWaiting.value.get(tabId) || hasPendingQuestion(tabId))
  const lost = lostLink.value
  const retryReason = status !== 'connecting' && lost?.to !== 'server' ? undefined
    : activeTab?.refusal === 'session-limit' ? 'Session limit'
    : activeTab?.transportFailure ? shortFailureLabel(activeTab.transportFailure) : undefined
  // `sessionTitle` is the CLI's auto-generated topic ("Fix auth bug") and only
  // shows up a turn or two in; until then name the session by its folder. A page
  // with a chat of its own says what the tab of the chat says, and so does the
  // browser client, which draws that tab itself.
  const sessionName = isBrowserHost() ? sessionNames.value.get(tabId)
    : activeTab?.name || activeTab?.sessionTitle || activeTab?.folderName || activeTab?.label

  return (
    // The row stands in the head of the panel, beside the tabs of the program,
    // where the program leaves a place for it (`--kamin-head-left`/`-right`);
    // the progress of a plan is a row of its own under it.
    <div class="chat-header" id="chat-header">
      <div class="chat-header-row">
        <div class="chat-controls">
          {waiting ? <WaitingMark /> : <ConnectionStatusBadge
            status={lost && status === 'connected' ? 'connecting' : status}
            lost={lost?.to}
            error={activeTab?.error}
            nextRetryAt={activeTab?.nextRetryAt}
            retryAttempt={activeTab?.retryAttempt}
            refusal={activeTab?.refusal}
            transportFailure={activeTab?.transportFailure}
            syncFailed={activeTab?.workspaceSyncFailed}
            syncWait={activeTab?.workspaceSyncWait}
          />}
          <SessionMenu key={tabId} tabId={tabId} title={sessionName || 'Session'} connected={connected}
            conversationId={activeTab?.conversationId} />
          <div class="header-btn-group" style="margin-left:auto">
            <ReconnectButton reason={retryReason} onClick={() => bridge.reconnectTab(tabId)} />
          </div>
        </div>
      </div>
      {/* Context, tokens, cost and Compact live in the row under the chat input
          (UsageLimitsRow); only the plan progress stays up here, when a plan exists. */}
      {activePlan.value && (
        <div class="chat-header-plan"><PlanProgress /></div>
      )}
    </div>
  )
}
