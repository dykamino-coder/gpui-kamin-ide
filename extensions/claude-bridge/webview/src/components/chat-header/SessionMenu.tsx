import { useEffect, useRef, useState } from 'preact/hooks'
import { escapePriority, useEscapeLayer } from '../../lib/escape-router'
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
import { CommandsButton } from './CommandsButton'
import { DiagnosticButton } from './DiagnosticButton'
import { MemoryInfoButton } from './MemoryInfoButton'
import { ChatStatistics } from './ChatStatistics'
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
  const [state, setState] = useState<{ pinned?: boolean; hasFolder?: boolean }>({})
  const pinned = browser ? pinnedTabs.value.has(tabId) : state.pinned
  const close = () => { setOpen(false); setTargets(false); trigger.current?.focus() }
  useEscapeLayer(open, escapePriority.menu, () => {
    if (targets) { setTargets(false); panel.current?.querySelector<HTMLButtonElement>('.open-project')?.focus() }
    else close()
  }, () => panel.current)

  useEffect(() => {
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
      if (panel.current?.contains(el) || trigger.current?.contains(el) || el.closest?.('.commands-popover')) return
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
    <button class="session-title" aria-label={title} data-tooltip={title} type="button" ref={trigger} aria-expanded={open}
      onClick={() => open ? close() : setOpen(true)}
      onKeyDown={e => { if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true) } }}>
      <span>{title}</span><i class="fas fa-chevron-down" aria-hidden="true" />
    </button>
    <div class="session-actions" role="group" aria-label="Session actions" ref={panel} hidden={!open}
      onKeyDown={e => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
        e.preventDefault()
        const list = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
        const index = list.indexOf(e.target as HTMLButtonElement)
        list[(index + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus()
      }}>
      <TurnStepsButton />
      <button type="button" aria-pressed={showSystemLines.value}
        onClick={() => { showSystemLines.value = !showSystemLines.value }}>
        <i class="fas fa-filter" aria-hidden="true" />Show system lines
      </button>
      <hr />
      <button type="button" disabled={pinned === undefined} onClick={() => void run(pinned ? 'unpin' : 'pin')}>
        <i class="fas fa-thumbtack" />{pinned ? 'Unpin session' : 'Pin session'}
      </button>
      {connected && <RegenerateTitleButton onClick={() => { close(); bridge.regenerateTitle(tabId) }} />}
      {conversationId && <button type="button" class="copy-id"
        onClick={() => void copyWithFeedback(conversationId, 'Copied')}>
        <i class="far fa-copy" aria-hidden="true" />Copy conversation ID
      </button>}
      <DownloadJsonlButton menu onDownload={() => ownErrors(bridge).downloadJsonl(tabId)} />
      <DiagnosticButton tabId={tabId} />
      {!browser && <>
        <button type="button" class="open-project" disabled={!state.hasFolder} aria-expanded={targets}
          onClick={() => setTargets(!targets)}>
          <i class="fas fa-arrow-up-right-from-square" />Open in<i class="fas fa-chevron-right" />
        </button>
        {targets && <div class="session-targets">
          <button type="button" onClick={() => void run('explorer')}><i class="fas fa-folder-open" />File Explorer</button>
          <button type="button" onClick={() => void run('terminal')}><i class="fas fa-terminal" />Terminal</button>
        </div>}
      </>}
      <hr />
      <CommandsButton tabId={tabId} visible={open} />
      {open && <MemoryInfoButton />}
      {open && <ChatStatistics key={tabId} tabId={tabId} />}
      <hr />
      <button class="delete-session" type="button" disabled={browser ? !conversationId : pinned === undefined}
        onClick={() => void run('delete')}><i class="far fa-trash-can" />Delete session</button>
    </div>
  </>
}
