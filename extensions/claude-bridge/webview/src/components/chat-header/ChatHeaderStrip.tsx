import type { JSX } from 'preact'
import { useBridge } from '../../hooks/useBridge'
import { tabs, activeTabId } from '../../signals/tabs'
import { ConnectionStatusBadge } from './ConnectionStatusBadge'
import { activePlan } from '../../signals/plan'
import { PlanProgress } from './PlanProgress'
import { DisconnectButton } from './DisconnectButton'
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
  const retryReason = status !== 'connecting' ? undefined
    : activeTab?.refusal === 'session-limit' ? 'Session limit'
    : activeTab?.transportFailure ? shortFailureLabel(activeTab.transportFailure) : undefined
  // `sessionTitle` is the CLI's auto-generated topic ("Fix auth bug") and only
  // shows up a turn or two in; until then name the session by its folder. A page
  // with a chat of its own says what the tab of the chat says.
  const sessionName = activeTab?.name || activeTab?.sessionTitle || activeTab?.folderName || activeTab?.label || ''

  return (
    // The row stands in the head of the panel, beside the tabs of the program,
    // where the program leaves a place for it (`--kamin-head-left`/`-right`);
    // the progress of a plan is a row of its own under it.
    <div class="chat-header" id="chat-header">
      <div class="chat-header-row">
        <div class="chat-controls">
          <ConnectionStatusBadge
            status={status}
            error={activeTab?.error}
            nextRetryAt={activeTab?.nextRetryAt}
            retryAttempt={activeTab?.retryAttempt}
            refusal={activeTab?.refusal}
            transportFailure={activeTab?.transportFailure}
            syncFailed={activeTab?.workspaceSyncFailed}
          />
          <SessionMenu key={tabId} tabId={tabId} title={sessionName || 'Session'} connected={connected}
            conversationId={activeTab?.conversationId} />
          <div class="header-btn-group" style="margin-left:auto">
            {/* Reconnect is always available (re-opens the WS → server --resume's the
                same conversation). Disconnect only makes sense while connected — it
                drops the WS, which makes the server kill the Claude CLI process. */}
            <ReconnectButton reason={retryReason} onClick={() => bridge.reconnectTab(tabId)} />
            {connected && <DisconnectButton onClick={() => bridge.disconnectTab(tabId)} />}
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
