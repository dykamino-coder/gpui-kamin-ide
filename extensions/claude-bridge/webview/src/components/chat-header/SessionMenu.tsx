import { Button } from '../ui/Button'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { escapePriority, useEscapeLayer } from '../../lib/escape-router'
import { useChatPopup } from '../../hooks/useChatPopup'
import { keepChatWriter, menuReturn } from '../../lib/chat-focus'
import { useBridge } from '../../hooks/useBridge'
import { isBrowserHost } from '../../lib/webview-api'
import { copyWithFeedback } from '../../lib/clipboard'
import { togglePinTab } from '../../lib/tabs-persist'
import { activeTabId, pinnedTabs } from '../../signals/tabs'
import { savedSessionsSignal } from '../../signals/saved-sessions'
import { deleteConversation } from '../../hooks/useSavedSessions'
import { showToast } from '../../signals/toasts'
import { askToConfirm } from '../../signals/confirm'
import { SESSION_MENU, type SessionMenuAction, type SessionMenuResult } from '@kamin/bridge-contracts/session-menu'
import './session-menu.css'
import { showSystemLines } from '../../signals/turn-steps'
import { TurnStepsButton } from './TurnStepsButton'
import { useMenuSection } from './useMenuSection'
import { CommandsButton } from './CommandsButton'
import { DiagnosticButton } from './DiagnosticButton'
import { MemoryInfoButton } from './MemoryInfoButton'
import { ChatStatistics } from './ChatStatistics'
import { DisconnectButton } from './DisconnectButton'
import { RegenerateTitleButton } from './RegenerateTitleButton'
import { DownloadJsonlButton } from './DownloadJsonlButton'
import { errorText, ownErrors } from '../../lib/own-errors'

interface Props { tabId: string; title: string; connected: boolean; conversationId?: string }

export function SessionMenu({ tabId, title, connected, conversationId }: Props) {
  const bridge = useBridge()
  const browser = isBrowserHost()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [targets, setTargets] = useState(false)
  const choices = useMenuSection(targets)
  const [state, setState] = useState<{ pinned?: boolean; hasFolder?: boolean }>({})
  const pinned = browser ? pinnedTabs.value.has(tabId) : state.pinned
  const restore = useRef<ReturnType<typeof menuReturn> | null>(null)
  const show = () => { restore.current = menuReturn(trigger.current); setOpen(true) }
  const close = () => { setOpen(false); setTargets(false); restore.current?.() }
  useChatPopup(open, panel, 'header')
  useEscapeLayer(open, escapePriority.menu, () => {
    if (targets) { setTargets(false); panel.current?.querySelector<HTMLButtonElement>('.open-project')?.focus() }
    else close()
  }, () => panel.current)

  // Move focus in the same commit that enables Escape. A deferred focus
  // could otherwise take it back from the opener while the menu closes.
  useLayoutEffect(() => {
    if (!open) return
    let live = true
    panel.current?.scrollTo?.(0, 0)
    panel.current?.querySelector('button')?.focus()
    if (!browser) {
      setState({})
      void ownErrors(bridge).invoke(SESSION_MENU, tabId, 'state').then(reply => {
        const result = reply as SessionMenuResult
        if (live && result?.ok) setState(result)
      }).catch((error) => { if (live) showToast({ type: 'error', title: 'Session actions unavailable', message: errorText(error) }) })
    }
    const outside = (e: Event) => {
      const el = e.target as Element
      if (panel.current?.contains(el) || trigger.current?.contains(el)) return
      if (e.type === 'pointerdown') restore.current?.(true)
      setOpen(false)
      setTargets(false)
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    return () => {
      live = false
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
    }
  }, [open, tabId, browser])

  async function run(action: Exclude<SessionMenuAction, 'state'>) {
    close()
    try {
      if (action === 'delete') {
        if (!await askToConfirm({ title: 'Delete session?', text: 'This will close the session and permanently delete its conversation history from the server. Project files will be kept.',
          confirmLabel: 'Delete session' })) return
      }
      if (activeTabId.peek() !== tabId) return
      if (browser) {
        if (action === 'delete' && conversationId) {
          const reload = async () => { savedSessionsSignal.value = await ownErrors(bridge).getSavedSessions() }
          if (await deleteConversation(ownErrors(bridge), conversationId, reload)) await reload()
        } else if (action === 'pin' || action === 'unpin') togglePinTab(tabId)
        return
      }
      const result = await ownErrors(bridge).invoke(SESSION_MENU, tabId, action) as SessionMenuResult
      if (!result?.ok) throw new Error(result?.error || 'Session action unavailable.')
    } catch (error) {
      showToast({ type: 'error', title: 'Session action failed', message: errorText(error) })
    }
  }

  return <>
    <Button size="bare" class="session-title" aria-label={title} data-tooltip={title} data-tooltip-cut buttonRef={trigger} aria-expanded={open}
      onMouseDown={keepChatWriter} onClick={() => open ? close() : show()}
      onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); show() } }}>
      <span>{title}</span><span class="session-folder" /><i class="fas fa-chevron-down" aria-hidden="true" />
    </Button>
    <div class="session-actions" role="group" aria-label="Session actions" ref={panel} hidden={!open}
      onKeyDown={e => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
        e.preventDefault()
        const list = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
        const index = list.indexOf(e.target as HTMLButtonElement)
        list[(index + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus()
      }}>
      <TurnStepsButton />
      <Button size="bare" aria-pressed={showSystemLines.value}
        onClick={() => { showSystemLines.value = !showSystemLines.value }}>
        <i class="fas fa-filter" aria-hidden="true" />Show system lines
      </Button>
      <hr />
      <Button size="bare" disabled={pinned === undefined} onClick={() => void run(pinned ? 'unpin' : 'pin')}>
        <i class="fas fa-thumbtack" />{pinned ? 'Unpin session' : 'Pin session'}
      </Button>
      <RegenerateTitleButton disabled={!connected} onClick={() => { close(); bridge.regenerateTitle(tabId) }} />
      <DisconnectButton disabled={!connected} onClick={() => { close(); bridge.disconnectTab(tabId) }} />
      {conversationId && <Button size="bare" class="copy-id"
        onClick={() => void copyWithFeedback(conversationId, 'Copied')}>
        <i class="far fa-copy" aria-hidden="true" />Copy conversation ID
      </Button>}
      <DownloadJsonlButton menu onDownload={() => ownErrors(bridge).downloadJsonl(tabId)} />
      <DiagnosticButton tabId={tabId} />
      {!browser && <>
        <Button size="bare" class="open-project" disabled={!state.hasFolder} aria-expanded={targets}
          onClick={() => setTargets(!targets)}>
          <i class="fas fa-arrow-up-right-from-square" />Open in<i class="fas fa-chevron-right" />
        </Button>
        {targets && <div class="session-targets" ref={choices}>
          <Button size="bare" onClick={() => void run('explorer')}><i class="fas fa-folder-open" />File Explorer</Button>
          <Button size="bare" onClick={() => void run('terminal')}><i class="fas fa-terminal" />Terminal</Button>
        </div>}
      </>}
      <hr />
      <CommandsButton tabId={tabId} onOpen={close} returnFocus={outside => restore.current?.(outside)} />
      {open && <MemoryInfoButton />}
      {open && <ChatStatistics key={tabId} tabId={tabId} />}
      <hr />
      <Button size="bare" class="delete-session" disabled={browser ? !conversationId : pinned === undefined}
        onClick={() => void run('delete')}><i class="far fa-trash-can" />Delete session</Button>
    </div>
  </>
}
