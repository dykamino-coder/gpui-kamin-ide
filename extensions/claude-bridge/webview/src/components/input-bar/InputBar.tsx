import { Button } from '../ui/Button'
import type { ComponentChildren, JSX } from 'preact'
import { useRef, useState, useEffect, useMemo } from 'preact/hooks'
import { hasPendingQuestion } from '../../signals/widgets'
import { togglePlanPermission } from '../dropdown/permission-state'
import { useBridge } from '../../hooks/useBridge'
import { useSlashAutocomplete } from '../../hooks/useSlashAutocomplete'
import { useInputHistory } from '../../hooks/useInputHistory'
import { useClipboardPaste } from '../../hooks/useClipboardPaste'
import { useVoiceInput } from '../../hooks/useVoiceInput'
import { tabHibernation, setTabHibernation } from '../../signals/ui'
import { turnBusy } from '../../lib/turn-busy'
import { jsonlEntriesByTab } from '../../signals/jsonl-store'
import { activeTabId, tabs } from '../../signals/tabs'
import { returnToMessage } from '../../lib/chat-focus'
import { sessionBindingPending } from '../../signals/session-binding'
import { replayProgressByTab } from '../../signals/replay-progress'
import { activeLocalQueue } from '../../signals/queue'
import { AttachmentsArea } from './AttachmentsArea'
import { PromptTextarea } from './PromptTextarea'
import { ResumeNotFoundNotice } from './ResumeNotFoundNotice'
import { activeEngineRefusal } from '../../signals/engine-refusal'
import { ConnectionErrorNotice } from './ConnectionErrorNotice'
import { KeptRefusalNotice } from './KeptRefusalNotice'
import { sendHint, SendButton } from './SendButton'
import type { SendMode } from './SendButton'
import { AttachButton } from './AttachButton'
import { VoiceButton } from './VoiceButton'
import { InputControls } from './InputControls'
import { SlashAutocomplete } from './SlashAutocomplete'
import { ActiveFileStatusBar } from './ActiveFileStatusBar'
import { RESUME_NOT_FOUND } from '@kamin/bridge-client/transcript'
import { SESSION_LIMIT_NOTICE, waitingForSessionSlot } from '../../lib/session-admission'
import { UsageLimitsRow } from './UsageLimitsRow'
import { useTabSend } from './useTabSend'
import { useHeldSend, type HeldSend } from './use-held-send'
import { HELD_SEND_NOTICE, NOT_CONNECTED_WARNING, sendGate } from './send-gate'
import { showToast } from '../../signals/toasts'
import { sendSizeRefusal } from '../../lib/send-size'
import { useAutoFocusOnTabSwitch } from './useAutoFocusOnTabSwitch'
import { useAppendToInputBridge } from './useAppendToInputBridge'
import { useInputDraft } from './useInputDraft'
import { engineInfo } from '../../signals/agent'
import { captureDraftOwner, draftOperations, draftSaveFailures, ownsDraft, retryDraftSave } from '../../lib/draft-owner'
import { escapePriority, useEscapeLayer } from '../../lib/escape-router'
export function InputBar({ children }: { children?: ComponentChildren } = {}): JSX.Element {
  const bridge = useBridge()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [, setHasText] = useState(false) // re-renders the send controls as text comes and goes

  const [slashState, slashHandlers] = useSlashAutocomplete()
  useEscapeLayer(slashState.visible, escapePriority.completion, slashHandlers.hide, () => textareaRef.current)
  const history = useInputHistory(tabs.value)
  const { onPaste } = useClipboardPaste()
  const send = useTabSend(bridge)

  const [voiceState, voiceHandlers] = useVoiceInput()

  // Show voice button when Whisper URL is configured or mic bridge connected
  useEffect(() => {
    bridge
      .getConfig()
      .then((cfg) => {
        if (cfg.whisperUrl) voiceHandlers.setVisible(true)
      })
      .catch(() => {})
  }, [])

  const tabId = activeTabId.value
  const tab = tabs.value.find((t) => t.id === tabId)
  const atSessionLimit = waitingForSessionSlot(tab)
  const refusal = activeEngineRefusal.value
  const connStatus = refusal ? 'error' : tab?.status ?? 'disconnected'
  // The same answer the Escape key uses (lib/turn-busy): a prompt not known to
  // be ready or an engine still reporting work keeps Stop in place.
  const isBusy = !refusal && turnBusy(tabId)
  const canSteer = isBusy && !!engineInfo(tab?.engine).immediateClarification
  // The chat still shows the PREVIOUS session while a big one replays, but
  // `activeTabId` already points at the new one. Sending in that window delivers
  // the message to a session the user cannot see — so hold until the view and
  // the target agree.
  const isSwitching = sessionBindingPending.value
  // A session whose historical transcript is still downloading is not ready for
  // input — the chat paints its first entries (clearing `isSwitching`) well
  // before replay completes, so without this the box went live mid-load, before
  // the compact strip and console had caught up. `replayProgress` is non-null
  // ONLY during that download and self-clears at replay-complete, so this can
  // never wedge the box on (a small/empty session sends no progress → enabled).
  const isLoading = tabId ? replayProgressByTab.value.get(tabId) != null : false
  const qCount = activeLocalQueue.value.length

  const { ready: draftReady, clearDraft } = useInputDraft({ tabId: tabId ?? undefined, textareaRef, setHasText })
  const isNotReady = isSwitching || isLoading || !draftReady
  // A restored chat that is not connected yet: its first keystroke wakes it.
  const waking = tab?.dormant === true
  const manual = tab?.manuallyDisconnected === true
  const gate = sendGate(connStatus, isNotReady, waking || manual)
  const wake = useMemo(() => ({ requested: false }), [tabId, waking])
  function wakeDormant() {
    if (!waking || !tabId || wake.requested) return
    wake.requested = true
    bridge.warmSession(tabId)
  }
  useAppendToInputBridge(textareaRef, setHasText)
  useAutoFocusOnTabSwitch(tabId ?? undefined, textareaRef)

  const operations = draftOperations.value.filter((op) => op.owner.tabId === tabId && ownsDraft(op.owner))
  // A draft this view could not save (or read back) — said, with the act that resolves it.
  const saveFailure = tabId ? draftSaveFailures.value.get(tabId) : undefined
  const currentOwner = tabId ? captureDraftOwner() : undefined
  const currentOperations = operations.filter((op) => op.owner === currentOwner)
  const sendMode: SendMode = isBusy && !(currentOperations.length === 0 && send.hasContent(textareaRef.current?.value ?? '')) ? 'stop' : 'send'
  const preparationType =
    currentOperations.find((op) => op.type !== 'file' && op.type !== 'file-picker')?.type ??
    currentOperations[0]?.type ??
    'file'
  const preparationReason = currentOperations.some((op) => op.status === 'failed')
    ? 'Resolve the failed attachment or transcription before sending.'
    : {
        file: 'Attaching file…',
        'file-picker': 'Choosing file…',
        microphone: 'Requesting microphone access…',
        recording: 'Recording…',
        transcribing: 'Transcribing…',
      }[preparationType]

  const { held, hold, cancel, changed, matches } = useHeldSend(
    tabId, gate, sendMode === 'stop', textareaRef, handleButtonClick,
  )
  function handleButtonClick(steer = false, original?: HeldSend): void {
    if (!tabId) return
    // A resumed session can be mid-generation while its transcript downloads.
    if (sendMode === 'stop') {
      send.stop(tabId)
      returnToMessage(tabId)
      return
    }
    if (tab?.resumeNotFound || atSessionLimit || refusal) return

    // Never send into the gap between "session selected" and "session shown", or
    // while its transcript is still downloading. A reconnecting chat takes the
    // message (the host holds it for the chat's conversation); a disconnected
    // one keeps it in the box and says so.
    const owner = captureDraftOwner()
    if (!owner) return
    // Re-read at the event boundary: a picker can start before the next render.
    if (draftOperations.peek().some((op) => op.owner === owner)) return
    try {
      const message = original?.message ?? send.buildMessage(textareaRef.current)
      if (!message) return
      // Too large: said now, and the text stays in the box (nor goes to history).
      const tooLarge = sendSizeRefusal(tabId, message)
      if (tooLarge) {
        showToast({ type: 'error', title: 'Message delivery', message: tooLarge })
        return
      }
      if (gate === 'wait') {
        // Not silently: the send is held and goes once the chat has loaded.
        // A restored chat is woken by it too (text set without typing).
        if (manual) bridge.reconnectTab(tabId)
        else wakeDormant()
        hold(tabId, message, steer)
        return
      }
      if (gate === 'not-connected') {
        showToast({ type: 'info', title: 'Message delivery', message: NOT_CONNECTED_WARNING })
        return
      }
      history.push(tabId, message)
      history.reset(tabId)
      send.sendToTerminal(tabId, message, steer)
      if (!original || matches(original)) clearDraft()
      slashHandlers.hide()
    } catch (error) {
      showToast({
        type: 'error',
        title: 'Message delivery',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  function handleKeyDown(e: KeyboardEvent): void {
    if (e.isComposing || e.keyCode === 229) return
    if (tab && !slashState.visible && e.key === 'Tab' && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      if (isBusy || hasPendingQuestion(tab.id)) return
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) bridge.changePermissionMode(tab.id, togglePlanPermission(tab), tab.sessionId)
      return
    }
    if (canSteer && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'm') {
      e.preventDefault()
      e.stopPropagation()
      if (sendMode === 'send') handleButtonClick(true)
      return
    }
    if (slashState.visible && e.key !== 'Escape') {
      const handled = slashHandlers.onKeyDown(e)
      if (handled) {
        e.preventDefault()
        // Completion owns the key used to select or navigate its entries.
        e.stopPropagation()
        if (e.key === 'Tab' || e.key === 'Enter') {
          const cmd = slashHandlers.applySelected()
          if (cmd && textareaRef.current) {
            textareaRef.current.value = cmd
            textareaRef.current.dispatchEvent(new Event('input', { bubbles: true }))
            textareaRef.current.focus()
            slashHandlers.hide()
            setHasText(true)
          }
        }
        return
      }
    }
    // ArrowUp/Down — input history navigation (seed from JSONL on first use)
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && tabId) {
      const el = textareaRef.current
      if (!el) return
      const val = el.value
      const pos = el.selectionStart ?? 0
      const atFirstLine = val.slice(0, pos).indexOf('\n') === -1
      const atLastLine = val.slice(pos).indexOf('\n') === -1
      if (e.key === 'ArrowUp' && (val === '' || atFirstLine)) {
        if (!isNotReady) history.seedFromEntries(tabId, jsonlEntriesByTab.peek().get(tabId) ?? [])
        const prev = history.navigate(tabId, 'up', val)
        if (prev !== null) {
          e.preventDefault()
          el.value = prev
          setHasText(!!prev)
          // Direct value assignment does not trigger the textarea's auto-grow handler.
          el.dispatchEvent(new Event('input', { bubbles: true }))
          requestAnimationFrame(() => {
            el.selectionStart = el.selectionEnd = prev.length
          })
        }
      } else if (e.key === 'ArrowDown' && (val === '' || atLastLine)) {
        const next = history.navigate(tabId, 'down', val)
        if (next !== null) {
          e.preventDefault()
          el.value = next
          setHasText(!!next)
          el.dispatchEvent(new Event('input', { bubbles: true }))
          requestAnimationFrame(() => {
            el.selectionStart = el.selectionEnd = next.length
          })
        }
      }
      return
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      // Empty Enter never interrupts a running turn; only clicking Stop does.
      if (sendMode === 'stop') return
      handleButtonClick()
    }
  }

  function handleInput(value: string, restored: boolean): void {
    changed()
    slashHandlers.onInput(value)
    const typed = !!value.trim()
    setHasText(typed)
    // A synchronized draft resizes the prompt but only its author wakes the CLI.
    if (restored || !tabId || !typed || refusal || manual) return
    if (waking) wakeDormant()
    else if (tabHibernation.peek().get(tabId) === 'asleep') {
      setTabHibernation(tabId, 'waking')
      bridge.warmSession(tabId)
    }
  }

  function handleSlashSelect(cmd: string): void {
    if (!textareaRef.current) return
    textareaRef.current.value = cmd
    textareaRef.current.dispatchEvent(new Event('input', { bubbles: true }))
    textareaRef.current.focus()
    slashHandlers.hide()
    setHasText(true)
  }

  return (
    <div
      class={`input-bar${gate !== 'send' && sendMode !== 'stop' ? ' disabled' : ''}`}
      id="input-bar"
      title={isNotReady && sendMode !== 'stop' ? 'Loading the session…' : undefined}
    >
      {children}
      {tab?.resumeNotFound && tabId && (
        <ResumeNotFoundNotice
          onNew={() => bridge.chooseNewConversation(tabId)}
          onRetry={() => bridge.retryStoredConversation(tabId)}
        />
      )}
      {atSessionLimit && (
        <div role="status" class="session-limit-notice">
          <strong>Session limit reached.</strong> {SESSION_LIMIT_NOTICE}
        </div>
      )}
      {tabId && <KeptRefusalNotice bridge={bridge} tabId={tabId} input={() => textareaRef.current?.value ?? ''} />}
      {tab && (refusal || (connStatus === 'error' && tab.error && !(tab.resumeNotFound && tab.error === RESUME_NOT_FOUND))) && (
        <ConnectionErrorNotice error={tab.error ?? ''} refusal={refusal}
          onRetry={tab.resumeNotFound ? undefined : () => waking ? wakeDormant() : bridge.retryStoredConversation(tab.id)} />
      )}
      {tab?.workspaceSyncWait && !tab.nextRetryAt && (connStatus === 'connected' || connStatus === 'connecting') && (
        <div role="status" class="workspace-sync-notice">
          <strong>{tab.workspaceSyncWait}</strong> New messages wait for workspace hooks.
        </div>
      )}
      <ActiveFileStatusBar />
      <div class="input-wrapper">
        <AttachmentsArea />
        {saveFailure && tabId && (
          <div role="alert" class="draft-operations">
            <span>{saveFailure.reason}</span>
            <Button size="compact" onClick={() => retryDraftSave(tabId)}>
              {saveFailure.kind === 'save' ? 'Retry' : 'Dismiss'}
            </Button>
          </div>
        )}
        {held && held.tabId === tabId && (
          <div role="status" class="draft-operations held-send">
            <span>{HELD_SEND_NOTICE}</span>
            <Button size="compact" onClick={() => cancel()}>
              Cancel
            </Button>
          </div>
        )}
        {operations.length > 0 && (
          <div role="status" class="draft-operations">
            <span>{preparationReason}</span>
            {operations.map((op) => (
              <div key={op.id}>
                <span>
                  {op.label}
                  {op.status === 'failed' ? `: ${op.error}` : ''}
                </span>
                {op.status === 'failed' && (
                  <Button size="compact" onClick={op.retry}>
                    Retry
                  </Button>
                )}
                <Button size="compact" variant="danger" onClick={op.discard}>
                  Discard
                </Button>
              </div>
            ))}
          </div>
        )}
        <PromptTextarea textareaRef={textareaRef} onInput={handleInput} onKeyDown={handleKeyDown} onPaste={onPaste} />
        <div class="composer-actions">
          <AttachButton />
          <VoiceButton voiceState={voiceState} onToggle={voiceHandlers.toggle} />
          {!atSessionLimit && (
            <>
              <InputControls
                steer={
                  canSteer
                    ? {
                        ready: sendMode === 'send' && currentOperations.length === 0,
                        run: () => {
                          handleButtonClick(true)
                          textareaRef.current?.focus()
                        },
                      }
                    : undefined
                }
              />
              <SendButton
                mode={sendMode}
                hint={manual ? 'Reconnect and send' : refusal?.message ?? sendHint(isBusy, canSteer)}
                queueCount={qCount}
                disabled={sendMode !== 'stop' && (!!refusal || currentOperations.length > 0)}
                onClick={() => handleButtonClick()}
              />
            </>
          )}
        </div>
      </div>
      {!atSessionLimit && <UsageLimitsRow />}
      <SlashAutocomplete
        query={slashState.query}
        matches={slashState.matches}
        selectedIndex={slashState.selectedIndex}
        visible={slashState.visible}
        onSelect={handleSlashSelect}
        onHover={slashHandlers.selectIndex}
      />
    </div>
  )
}
