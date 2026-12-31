import { Button } from '../ui/Button'
import type { JSX } from 'preact'
import { createPortal } from 'preact/compat'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { useBridge } from '../../hooks/useBridge'
import { askHost, canRead, onPageShown } from '../../lib/page-shown'
import type { RunningCommand } from '@kamin/bridge-contracts/commands'
import { CommandCard, isCommandActive } from './CommandCard'
import './commands.css'
import { escapePriority, useEscapeLayer } from '../../lib/escape-router'
import { useChatPopup } from '../../hooks/useChatPopup'
import { afterChatDismiss } from '../../lib/chat-focus'

interface Props {
  tabId: string
  onOpen?: () => void
  returnFocus?: () => void
}

export function CommandsButton({ tabId, onOpen, returnFocus }: Props): JSX.Element {
  const bridge = useBridge()
  const root = useRef<HTMLDivElement>(null)
  const popover = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [runningOpen, setRunningOpen] = useState(true)
  const [completedOpen, setCompletedOpen] = useState(false)
  const [commands, setCommands] = useState<RunningCommand[]>([])
  const [now, setNow] = useState(Date.now())
  const [serverAvailable, setServerAvailable] = useState(false)
  const close = () => {
    setOpen(false)
    if (returnFocus) returnFocus()
    else root.current?.querySelector('button')?.focus()
  }
  useChatPopup(open, popover, 'header')
  useEscapeLayer(open, escapePriority.dialog, close, () => popover.current)
  // It ends with the button: a passive effect would hear the page for some time after.
  useLayoutEffect(() => {
    setCommands([])
    setOpen(false)
    setExpanded(false)
    setRunningOpen(true)
    setCompletedOpen(false)
    setServerAvailable(false)
    const off = bridge.onCommandsSnapshot((id, snapshot) => {
      if (id !== tabId) return
      setCommands(snapshot.commands)
      setServerAvailable(snapshot.serverAvailable !== false)
    })
    // The host publishes every change of the snapshot itself (client-commands).
    // A fresh mount has none yet, and the host drops sends to a hidden view:
    // ask for the current one on mount and whenever the view shows again.
    const refresh = () => {
      if (!canRead()) return
      askHost(() => bridge.commandAction(tabId, 'list', 'refresh'))
      setNow(Date.now())
    }
    refresh()
    const unshown = onPageShown(refresh)
    return () => {
      off()
      unshown()
    }
  }, [bridge, tabId])
  // Running tasks show how long they have run: a local clock, no host request.
  const ticking = open && commands.some(isCommandActive)
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const timer = setInterval(() => {
      if (!document.hidden) setNow(Date.now())
    }, 1000)
    return () => clearInterval(timer)
  }, [ticking])
  useEffect(() => {
    if (!open) return
    const outside = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node) && !popover.current?.contains(event.target as Node)) {
        setOpen(false)
        afterChatDismiss()
      }
    }
    document.addEventListener('mousedown', outside)
    return () => document.removeEventListener('mousedown', outside)
  }, [open])
  useEffect(() => {
    if (open) popover.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [open])
  const running = commands.filter(isCommandActive)
  const unresolved = commands.filter(command => command.status === 'indeterminate')
  const completed = commands.filter(command => !isCommandActive(command) && command.status !== 'indeterminate')
  return (
    <div class="commands-control" ref={root}>
      <Button
        class="commands-toggle"
        headerLabel="Background tasks"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          if (!open) onOpen?.()
          setOpen(!open)
        }}
      >
        <i class="fas fa-terminal" aria-hidden="true" />Background tasks
        {running.length > 0 && <span class="commands-badge">{running.length}</span>}
      </Button>
      {open &&
        createPortal(
          <div
            class={`commands-popover${expanded ? ' commands-expanded' : ''}`}
            ref={popover}
            role="dialog"
            aria-label="Background tasks"
          >
            <div class="commands-heading">
              <span>Background tasks</span>
              <div class="commands-toolbar">
                <Button size="icon" variant="ghost"
                  class="commands-icon"
                  aria-label="Clear completed tasks"
                  title="Clear completed tasks"
                  disabled={completed.length === 0}
                  onClick={() => bridge.commandAction(tabId, 'clear')}
                >
                  <i class="far fa-trash-can" aria-hidden="true" />
                </Button>
                <Button size="icon" variant="ghost"
                  class="commands-icon"
                  aria-label={expanded ? 'Restore popover size' : 'Expand popover'}
                  title={expanded ? 'Restore popover size' : 'Expand popover'}
                  aria-pressed={expanded}
                  onClick={() => setExpanded(!expanded)}
                >
                  <i class={expanded ? 'fas fa-compress' : 'far fa-square'} aria-hidden="true" />
                </Button>
                <Button size="icon" variant="ghost"
                  class="commands-icon"
                  aria-label="Close background tasks"
                  title="Close"
                  onClick={close}
                >
                  <i class="fas fa-xmark" aria-hidden="true" />
                </Button>
              </div>
            </div>
            <div class="commands-body">
              {!serverAvailable && (
                <p class="commands-note">
                  Local tasks · Server tasks will appear when connected to a supported server.
                </p>
              )}
              <section class="commands-section" aria-label="Running tasks">
                <Button size="bare"
                  class="commands-section-toggle"
                  aria-expanded={runningOpen}
                  onClick={() => setRunningOpen(!runningOpen)}
                >
                  <i class={`fas fa-caret-${runningOpen ? 'down' : 'right'}`} aria-hidden="true" />
                  Running <span>{running.length}</span>
                </Button>
                {runningOpen &&
                  (running.length ? (
                    running.map((command) => <CommandCard key={command.id} command={command} tabId={tabId} now={now} />)
                  ) : (
                    <p class="commands-empty">No running tasks</p>
                  ))}
              </section>
              {unresolved.length > 0 && (
                <section class="commands-section" aria-label="Unresolved tasks">
                  <p class="commands-note">The executor lost track of these tasks. Check their output before retrying.</p>
                  {unresolved.map(command => <CommandCard key={command.id} command={command} tabId={tabId} now={now} />)}
                </section>
              )}
              <section class="commands-section" aria-label="Completed tasks">
                <Button size="bare"
                  class="commands-section-toggle"
                  aria-expanded={completedOpen}
                  onClick={() => setCompletedOpen(!completedOpen)}
                >
                  <i class={`fas fa-caret-${completedOpen ? 'down' : 'right'}`} aria-hidden="true" />
                  Completed <span>{completed.length}</span>
                </Button>
                {completedOpen &&
                  (completed.length ? (
                    completed.map((command) => (
                      <CommandCard key={command.id} command={command} tabId={tabId} now={now} />
                    ))
                  ) : (
                    <p class="commands-empty">No completed tasks</p>
                  ))}
              </section>
            </div>
          </div>,
          root.current?.closest('.chat-header') ?? document.body,
        )}
    </div>
  )
}
