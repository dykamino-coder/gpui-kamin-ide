import type { ComponentChildren, JSX } from 'preact'
import { useRef, useState, useEffect, useMemo } from 'preact/hooks'
import { useBridge } from '../../hooks/useBridge'
import { useSlashAutocomplete } from '../../hooks/useSlashAutocomplete'
import { useInputHistory } from '../../hooks/useInputHistory'
import { useClipboardPaste } from '../../hooks/useClipboardPaste'
import { useVoiceInput } from '../../hooks/useVoiceInput'
import { tabHibernation, setTabHibernation } from '../../signals/ui'
import { turnBusy } from '../../lib/turn-busy'
import { jsonlEntriesByTab } from '../../signals/jsonl-store'
import { activeTabId, tabs } from '../../signals/tabs'
import { sessionBindingPending } from '../../signals/session-binding'
import { replayProgressByTab } from '../../signals/replay-progress'
import { activeLocalQueue } from '../../signals/queue'
import { AttachmentsArea } from './AttachmentsArea'
import { PromptTextarea } from './PromptTextarea'
import { ResumeNotFoundNotice } from './ResumeNotFoundNotice'
import { ConnectionErrorNotice } from './ConnectionErrorNotice'
import { KeptRefusalNotice } from './KeptRefusalNotice'
import { sendHint, SendButton } from './SendButton'
import type { SendMode } from './SendButton'
import { AttachButton } from './AttachButton'
import { VoiceButton } from './VoiceButton'
import { InputControls } from './InputControls'
import { SlashAutocomplete } from './SlashAutocomplete'
import { ScrollDownPill } from './ScrollDownPill'
import { ActiveFileStatusBar } from './ActiveFileStatusBar'
import { RESUME_NOT_FOUND } from '@kamin/bridge-client/session/resume-not-found'
import { SESSION_LIMIT_NOTICE, waitingForSessionSlot } from '../../lib/session-admission'
import { UsageLimitsRow } from './UsageLimitsRow'
import { useTabSend } from './useTabSend'
import { HELD_SEND_EXPIRED, HELD_SEND_LIMIT_MS, HELD_SEND_NOTICE, NOT_CONNECTED_WARNING, sendGate } from './send-gate'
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
  // Send pressed before the chat could take it (see send-gate).
  const [held, setHeld] = useState<{ tabId: string; steer: boolean; since: number } | null>(null)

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
      .then((cfg: any) => {
        if (cfg.whisperUrl) voiceHandlers.setVisible(true)
      })
      .catch(() => {})
  }, [])

  const tabId = activeTabId.value
  const tab = tabs.value.find((t) => t.id === tabId)
  const atSessionLimit = waitingForSessionSlot(tab)
  const connStatus = tab?.status ?? 'disconnected'
  // The same answer the Escape key uses (lib/turn-busy): a prompt not known to
  // be ready or an engine still reporting work keeps Stop in place.
  const isBusy = turnBusy(tabId)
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

  function handleButtonClick(steer = false): void {
    if (!tabId) return
    // Stop must work even while the transcript is still downloading — a resumed
    // session can be mid-generation during that 15-20s window, which is exactly
    // when interrupting matters most. Only SEND is gated below.
    if (sendMode === 'stop') {
      send.stop(tabId)
      return
    }
    if (tab?.resumeNotFound || atSessionLimit) return

    // Never send into the gap between "session selected" and "session shown", or
    // while its transcript is still downloading. A reconnecting chat takes the
    // message (the host holds it for the chat's conversation); a disconnected
    // one keeps it in the box and says so.
    const owner = captureDraftOwner()
    if (!owner) return
    // Re-read at the event boundary: a picker can start before the next render.
    if (draftOperations.peek().some((op) => op.owner === owner)) return
    try {
      const message = send.buildMessage(textareaRef.current)
      if (!message) return
      // Too large: said now, and the text stays in the box (nor goes to history).
      const tooLarge = sendSizeRefusal(tabId, message)
      if (tooLarge) {
        showToast({ type: 'error', title: 'Message delivery', message: tooLarge })
        return
      }
      const gate = sendGate(connStatus, isNotReady, waking)
      if (gate === 'wait') {
        // Not silently: the send is held and goes once the chat has loaded.
        // A restored chat is woken by it too (text set without typing).
        wakeDormant()
        setHeld((h) => (h?.tabId === tabId ? h : { tabId, steer, since: Date.now() }))
        return
      }
      if (gate === 'not-connected') {
        showToast({ type: 'info', title: 'Message delivery', message: NOT_CONNECTED_WARNING })
        return
      }
      history.push(tabId, message)
      history.reset(tabId)
      send.sendToTerminal(tabId, message, steer)
      clearDraft()
      slashHandlers.hide()
    } catch (error) {
      showToast({
        type: 'error',
        title: 'Message delivery',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  // A held send goes as soon as the gate opens, on the same tab only; a tab
  // switch or a turn that wants Stop drops it (the text stays in the draft).
  const gateNow = sendGate(connStatus, isNotReady, waking)
  useEffect(() => {
    if (!held) return
    if (held.tabId !== tabId || sendMode === 'stop') {
      setHeld(null)
      return
    }
    if (gateNow === 'wait') {
      // Never held forever: past the limit the text is back in the user's hands.
      const left = HELD_SEND_LIMIT_MS - (Date.now() - held.since)
      const timer = setTimeout(() => {
        setHeld(null)
        showToast({ type: 'info', title: 'Message delivery', message: HELD_SEND_EXPIRED })
      }, Math.max(0, left))
      return () => clearTimeout(timer)
    }
    setHeld(null)
    handleButtonClick(held.steer)
  }, [held, tabId, gateNow, sendMode])

  function handleKeyDown(e: KeyboardEvent): void {
    if (
      canSteer &&
      e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.shiftKey &&
      !e.isComposing &&
      e.key.toLowerCase() === 'm'
    ) {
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
          // Native 'input' event so PromptTextarea's handleInput runs its
          // auto-grow rAF — direct `.value =` assignment doesn't fire it,
          // so without this the textarea stayed at its single-line height
          // when navigating to a long historical prompt.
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
    slashHandlers.onInput(value)
    const typed = !!value.trim()
    setHasText(typed)
    // A synchronized draft resizes the prompt but only its author wakes the CLI.
    if (restored || !tabId || !typed) return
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
      class={`input-bar${sendGate(connStatus, isNotReady, waking) !== 'send' && sendMode !== 'stop' ? ' disabled' : ''}`}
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
      {connStatus === 'error' && tab?.error && !(tab.resumeNotFound && tab.error === RESUME_NOT_FOUND) && (
        <ConnectionErrorNotice
          error={tab.error}
          onRetry={tabId && !tab.resumeNotFound ? () => bridge.retryStoredConversation(tabId) : undefined}
        />
      )}
      <ScrollDownPill />
      <ActiveFileStatusBar />
      <div class="input-wrapper">
        <AttachmentsArea />
        {saveFailure && tabId && (
          <div role="alert" class="draft-operations">
            <span>{saveFailure.reason}</span>
            <button type="button" onClick={() => retryDraftSave(tabId)}>
              {saveFailure.kind === 'save' ? 'Retry' : 'Dismiss'}
            </button>
          </div>
        )}
        {held && held.tabId === tabId && (
          <div role="status" class="draft-operations held-send">
            <span>{HELD_SEND_NOTICE}</span>
            <button type="button" onClick={() => setHeld(null)}>
              Cancel
            </button>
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
                  <button type="button" onClick={op.retry}>
                    Retry
                  </button>
                )}
                <button type="button" onClick={op.discard}>
                  Discard
                </button>
              </div>
            ))}
          </div>
        )}
        <div class="input-textarea-row">
          <AttachButton />
          <VoiceButton voiceState={voiceState} onToggle={voiceHandlers.toggle} />
          <PromptTextarea textareaRef={textareaRef} onInput={handleInput} onKeyDown={handleKeyDown} onPaste={onPaste} />
          {!atSessionLimit && (
            <SendButton
              mode={sendMode}
              hint={sendHint(isBusy, canSteer)}
              queueCount={qCount}
              disabled={sendMode !== 'stop' && currentOperations.length > 0}
              onClick={() => handleButtonClick()}
            />
          )}
        </div>
        {!atSessionLimit && (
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
        )}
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
