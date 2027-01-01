import { Fragment } from 'preact'
import type { ComponentChildren, JSX } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import { listenForChatReturn } from '../lib/chat-focus'
import { useSignal } from '@preact/signals'

import { activeTabId } from '../signals/tabs'
import { initFailure, initializing } from '../signals/ui'

import { useBridge } from '../hooks/useBridge'
import { useInit } from '../hooks/useInit'
import { useBridgeListeners } from '../hooks/useBridgeListeners'
import { useGlobalEscapeCancel } from '../hooks/useGlobalEscapeCancel'
import { useCodeCopyButtons } from '../hooks/useCodeCopyButtons'
import { useMcpElicitationPrompt } from '../hooks/useMcpElicitationPrompt'
import { useThemeHotkey } from '../hooks/useThemeHotkey'
import { useDragDrop } from '../hooks/useDragDrop'

import { ContentArea } from '../components/layout/ContentArea'
import { ChatHeaderStrip } from '../components/chat-header/ChatHeaderStrip'
import { ConversationSegmentTabs } from '../components/jsonl-viewer/ConversationSegmentTabs'
import { NoSessionEmptyContent, RestoringContent, StartupFailure } from '../components/layout/EmptyState'
import { JsonlViewer } from '../components/jsonl-viewer/JsonlViewer'
import { ToolCounterToast } from '../components/chat-header/ToolCounterToast'
import { LiveLoopWarning } from '../components/chat-header/LoopWarning'
import { CliPanelNotice } from '../components/chat-header/CliPanelNotice'
import { PluginUpdateNotice } from '../components/chat-header/PluginUpdateNotice'
import { CliLinkNotice } from '../components/chat-header/CliLinkNotice'
import { FolderNotice } from '../components/chat-header/FolderNotice'
import { LostLinkNotice } from '../components/chat-header/LostLinkNotice'
import { UnheardStopNotice } from '../components/chat-header/UnheardStopNotice'
import { WidgetsPanel } from '../components/widgets/WidgetsPanel'
import { ZenBody } from '../components/terminal/ZenBody'
import { InputBar } from '../components/input-bar/InputBar'
import { Tooltip } from '../components/overlays/Tooltip'
import { ConfirmModalHost } from '../components/overlays/ConfirmModalHost'
import { DropOverlay } from '../components/overlays/DropOverlay'
import { NoTokenGateModal } from '../components/overlays/NoTokenGateModal'
import { SourceOfferModal } from '../components/customize/sources/SourceOfferModal'
import { PluginHookApprovalModal } from '../components/customize/hooks/PluginHookApprovalModal'
const COLUMN = 'display:flex;flex-direction:column;flex:1;min-width:0;height:100%;overflow:hidden;background:var(--page-ground)'

// The scroll host lives for the whole tab. Keeping the viewer directly in its
// children props retains the first rendered tree. This component returns the
// viewer as a child that Preact replaces when the history window moves.
function ChatPanelContents(): JSX.Element {
  return (
    <>
      <JsonlViewer />
      <ToolCounterToast />
    </>
  )
}

// Center editor-area chat panel. Flush (no card/border), with the IDE theme's
// editor surface shared by both hosts. Renders the
// active KaminIDE session's Claude conversation — chat + tool renderers + CLI
// terminal + input + widgets + agent tiles + plan/todos. Sessions themselves are
// KaminIDE-native (bound by the extension's SessionsBridge); this panel just
// shows whichever is active. Runs its own bridge listeners (separate iframe).
// A mounted Preact node links back to its parents. Keeping one in the root
// props can hold the previous chat trees across every switch.
export function ChatRoot({ renderAboveInput, Empty = NoSessionEmptyContent }: { renderAboveInput?: () => ComponentChildren; Empty?: () => JSX.Element } = {}): JSX.Element {
  const bridge = useBridge()
  const { isDragging } = useDragDrop()
  const promptDebounceTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const vscodeAvailable = useSignal(false)

  useBridgeListeners(bridge, promptDebounceTimers, vscodeAvailable, 'chat')
  useGlobalEscapeCancel(bridge)
  useLayoutEffect(listenForChatReturn, [])
  useCodeCopyButtons()
  useMcpElicitationPrompt(bridge)
  useThemeHotkey()
  // Init asks for the transcripts once its tabs are known (a second request here
  // sent every transcript to the chat twice at each start).
  useInit(bridge, 'chat')

  // The root subscribes ONLY to activeTabId/initializing. The signals of every
  // frame (thinking preview, console activity, colours) are in <ActivityStrip/>:
  // here they would render the whole tree in each frame of the stream.
  const tabId = activeTabId.value

  const overlays = (
    <>
      <DropOverlay active={isDragging} />
      <Tooltip />
      <ConfirmModalHost />
      <PluginHookApprovalModal />
      <SourceOfferModal />
    </>
  )

  if (!tabId) {
    // While the first restore pass (useInit) is still resolving, show a
    // "Restoring…" cue — NOT the "New session" welcome — so a returning user
    // whose saved session is still loading doesn't see the create-session button
    // flash on every cold launch (activeTabId is set asynchronously inside
    // useInit, so first paint always has tabId===null). The button is correct
    // ONLY once restore finished and there is genuinely no session.
    return (
      <Fragment>
        <NoTokenGateModal />
        <div style={COLUMN}>
          {initializing.value ? (
            <RestoringContent />
          ) : initFailure.value ? (
            <StartupFailure stage={initFailure.value.stage} reason={initFailure.value.reason} onRetry={initFailure.value.retry} />
          ) : (
            <Empty />
          )}
        </div>
        {overlays}
      </Fragment>
    )
  }

  return (
    <Fragment>
      <NoTokenGateModal />
      <div data-chat-column="" style={COLUMN}>
        <ChatHeaderStrip />
        <ZenBody tabId={tabId} feed={
          <ContentArea navigation={<ConversationSegmentTabs />}>
            <ChatPanelContents />
          </ContentArea>
        }>
          <LiveLoopWarning bridge={bridge} tabId={tabId} />
          <CliPanelNotice bridge={bridge} tabId={tabId} />
          <PluginUpdateNotice tabId={tabId} />
          <CliLinkNotice tabId={tabId} />
          <LostLinkNotice place="chat" />
          <UnheardStopNotice bridge={bridge} tabId={tabId} />
          <FolderNotice tabId={tabId} />
          <WidgetsPanel />
          <InputBar>{renderAboveInput?.()}</InputBar>
        </ZenBody>
      </div>
      {overlays}
    </Fragment>
  )
}
