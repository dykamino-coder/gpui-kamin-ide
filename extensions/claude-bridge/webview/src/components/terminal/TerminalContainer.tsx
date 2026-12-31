import type { JSX } from 'preact'
import { requestedConsole } from '../../lib/open-console'
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks'
import { useTerminal } from '../../hooks/useTerminal'
import { useTerminalResize } from '../../hooks/useTerminalResize'
import styles from './TerminalPanel.module.css'
import { activeTabId, tabs } from '../../signals/tabs'
import { askConsole } from '../../signals/terminal-cold'
import { tabHibernation } from '../../signals/ui'
import { engineInfo } from '../../signals/agent'
import { engineSwitchByTab, engineSwitchLabel } from '../../signals/engine-switch'
import { snd, sub } from '../../lib/bridge-transport'
import { askHost } from '../../lib/page-shown'
import { isBrowserHost } from '../../lib/webview-api'
import { SESSION_LIMIT_NOTICE, waitingForSessionSlot } from '../../lib/session-admission'
import { LoadingCue } from '../common/LoadingCue'
import { ConsoleHistory } from './ConsoleHistory'
import { keepConsoleKeys, takeConsoleKeys } from './ConsoleKeys'

interface TerminalContainerProps {
  tabId: string
  active: boolean
  /** Inset the xterm host like the native terminal `.session`; FitAddon
   *  includes the normal-screen scrollbar inside these symmetric bounds. */
  fill?: boolean
  zen?: boolean
  onReady?: (ready: boolean) => void
}

export function TerminalContainer({ tabId, active, fill = false, zen = false, onReady }: TerminalContainerProps): JSX.Element {
  const tab = tabs.value.find(item => item.id === tabId)
  const logOnly = engineInfo(tab?.engine).consoleLogOnly === true
  const { containerRef, terminalRef, fitAddonRef, hasOutput } = useTerminal(tabId, zen, logOnly)
  const atSessionLimit = waitingForSessionSlot(tab)
  const asleep = tab?.status === 'disconnected' ? tab.dormant === true : tabHibernation.value.get(tabId) === 'asleep'
  // The chat moves to a picked engine: the one it leaves has nothing more to say here.
  const move = engineSwitchByTab.value.get(tabId)
  const waitingForOutput = engineInfo(tab?.engine).consoleWaitsForOutput && tab?.status === 'connected'

  const line = active && hasOutput && !logOnly && !move

  // Before the terminal leaves the page: a passive effect ends too late for that.
  useLayoutEffect(() => {
    const console = containerRef.current
    return () => { if (console && activeTabId.peek() === tabId) keepConsoleKeys(console) }
  }, [tabId])
  useLayoutEffect(() => { onReady?.(hasOutput) }, [hasOutput, onReady])
  useLayoutEffect(() => { if (line) takeConsoleKeys(() => terminalRef.current?.focus()) }, [line])
  useTerminalResize({ containerRef, terminalRef, fitAddonRef, tabId })
  // After useTerminal has registered the terminal that takes the answer.
  useEffect(() => {
    askConsole(tabId)
    if (zen && !logOnly && requestedConsole(tabId) && !(document.activeElement instanceof HTMLTextAreaElement)) terminalRef.current?.focus()
  }, [tabId, zen])

  useEffect(() => {
    // Only the standalone native Console hosts the explicit permission action.
    // An engine whose console changes the mode (registry `consoleModeHint`).
    if (zen || !fill || !active || isBrowserHost() || !engineInfo(tab?.engine).consoleModeHint || !tab?.sessionId || !terminalRef.current) return
    const sessionId = tab.sessionId
    const current = (id: unknown, runtime: unknown) => {
      const live = tabs.value.find(t => t.id === id)
      // The live tab's engine still gives its console a mode (registry), not a name.
      return id === tabId && runtime === sessionId && activeTabId.value === tabId && !!live && !!engineInfo(live.engine).consoleModeHint && live.sessionId === runtime
    }
    const ready = (id: unknown, runtime: unknown) => { if (current(id, runtime)) askHost(() => snd('permission-console:ready', tabId, sessionId)) }
    const offered = sub('permission-console:requested', ready)
    const focus = sub('permission-console:focus', (id, runtime) => { if (current(id, runtime)) terminalRef.current?.focus() })
    ready(tabId, sessionId)
    return () => { offered(); focus() }
  }, [zen, active, fill, tabId, tab?.engine, tab?.sessionId])

  // Repaint immediately when this terminal becomes active (session switch). While
  // display:none, xterm skips rendering and its size is stale; without this the
  // terminal shows blank/old until the resize-observer's 150ms debounce catches
  // up — the "console doesn't show right away on switch-back" lag. Fit + refresh
  // on the next frame paints the current screen at once. The viewport goes to the
  // end only if it was following the output when the terminal was hidden; a user
  // reading scrollback comes back to the same place (xterm keeps that line).
  const followsOutput = useRef(true)
  useEffect(() => {
    if (!active) return
    const hide = () => {
      const buffer = terminalRef.current?.buffer?.active
      if (buffer) followsOutput.current = buffer.viewportY >= buffer.baseY
    }
    const raf = requestAnimationFrame(() => {
      const term = terminalRef.current
      const fit = fitAddonRef.current
      if (!term || !fit || !containerRef.current || containerRef.current.clientWidth === 0) return
      try {
        fit.fit()
        term.refresh(0, term.rows - 1)
        if (followsOutput.current) term.scrollToBottom()
      } catch { /* terminal disposed mid-switch */ }
    })
    return () => { cancelAnimationFrame(raf); hide() }
  }, [active])

  return (
    <div
      class={styles.terminalArea}
      data-awaiting-console={zen && !hasOutput ? '' : undefined}
      style={active ? undefined : 'display:none'}
    >
      <div
        ref={containerRef}
        data-chat-console={line ? (zen ? 'zen' : '') : undefined}
        class={styles.xtermContainer}
        style={fill || zen ? 'inset:8px 14px 10px 14px' : undefined}
      />
      {active && !move && !atSessionLimit && !hasOutput && tab?.status !== 'error' &&
        (asleep || tab?.status !== 'disconnected') ? (
        <ConsoleHistory tabId={tabId} standalone={!zen} reason={waitingForOutput && !asleep && !zen
          ? `${engineInfo(tab?.engine).cliName} is connected. Waiting for console output.` : undefined} />
      ) : (atSessionLimit || tab?.status === 'error' || !hasOutput) && (
        <div class={styles.connecting} role="status">
          {atSessionLimit ? (
            <><strong>Session limit reached</strong><span>{SESSION_LIMIT_NOTICE}</span></>
          ) : move ? (
            <LoadingCue compact title={engineSwitchLabel(move.step, engineInfo(move.engine).name, engineInfo(tab?.engine).name)} />
          ) : tab?.status === 'error' ? (
            <span>{tab.error || 'Session connection failed.'}</span>
          ) : <span>Not connected.</span>}
        </div>
      )}
    </div>
  )
}
