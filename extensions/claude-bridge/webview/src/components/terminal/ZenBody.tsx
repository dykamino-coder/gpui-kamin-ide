//! Заголовок остаётся снаружи. Лента и поле сохраняют дерево, размеры и прокрутку.
import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { tabs } from '../../signals/tabs'
import { onePage, pendingAttachments } from '../../signals/ui'
import { ConsoleHistory } from './ConsoleHistory'
import { useKeysOfLine } from './console-keys'
import { useConsoleSession } from './console-session'
import { noteConsolesMissed } from '../../signals/terminal-cold'
import { useBridge } from '../../hooks/useBridge'
import { choseField, writerChanged } from '../../lib/chat-focus'
import { useStandsAgain } from '../../lib/chat-stands'
import { askHost } from '../../lib/page-shown'
import { TerminalContainer } from './TerminalContainer'
import styles from './ZenBody.module.css'

/** What is typed waits unseen for a console that starts. After this it goes into
 * the field, where the person finds it. */
const CONSOLE_PATIENCE = 30_000

type Body = { tabId: string; feed: ComponentChildren; children: ComponentChildren }

export function ZenBody(props: Body) {
  return onePage.value ? <CanvasBody {...props} /> : <>{props.feed}{props.children}</>
}

function shown() {
  return !document.hidden && (window as Window & { __kaminZenConsole?: boolean }).__kaminZenConsole === true
}

function CanvasBody({ tabId, feed, children }: Body) {
  const [showConsole, show] = useState(shown)
  useLayoutEffect(() => {
    const sync = () => show(shown())
    window.addEventListener('kamin-zen-console', sync)
    document.addEventListener('visibilitychange', sync)
    sync()
    return () => {
      window.removeEventListener('kamin-zen-console', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])
  const tab = tabs.value.find(t => t.id === tabId)
  const { live, reason, log } = useConsoleSession(tab, showConsole)
  const [ready, setReady] = useState(false)
  const [editing, keep] = useState(false)
  // The first key may start the CLI. Until the writer leaves an empty field,
  // only the feed changes. Keep the same textarea, focus and IME composition.
  const track = (e: Event) => {
    const field = e.target
    if (!(field instanceof HTMLTextAreaElement)) return
    const at = field === document.activeElement
    // The page itself puts the caret into an empty field: nobody writes there yet.
    keep(was => !!field.value || e.type === 'pointerdown' || (e.type === 'focusin' ? was : at && (was || e.type === 'input')))
  }
  const full = showConsole && live && ready && !log && !editing && !pendingAttachments.value.length
  const body = useRef<HTMLDivElement>(null)
  // Whoever turns to the console with nothing written means its line.
  useLayoutEffect(() => {
    if (showConsole) keep(choseField(tabId) || !!body.current?.querySelector<HTMLTextAreaElement>('#prompt-input')?.value)
  }, [showConsole, tabId])
  const comes = showConsole && !reason && !log && !(live && ready)
  const [late, giveUp] = useState(false)
  useEffect(() => {
    if (!comes) return
    const timer = setTimeout(() => giveUp(true), CONSOLE_PATIENCE)
    return () => {
      clearTimeout(timer)
      giveUp(false)
    }
  }, [comes, tabId])
  // What stands in for a console that has yet to start is there at once.
  useStandsAgain(showConsole && (!live || ready || log || late))
  const none = !!reason || log || late
  useEffect(() => {
    if (showConsole && !comes || none) writerChanged()
  }, [showConsole, comes, none])
  useKeysOfLine(showConsole && live, showConsole && live && ready, log)
  return (
    <div ref={body} class={styles.body} data-no-console={none ? '' : undefined}>
      <div class={styles.feed} style={full ? 'position:static' : undefined}>
        <div class={styles.feed} inert={showConsole} style={showConsole ? 'visibility:hidden' : undefined}>{feed}</div>
        {showConsole && (live
          ? <Console key={tabId} tabId={tabId} onReady={setReady} />
          : <ConsoleHistory key={tabId} tabId={tabId} reason={reason} />)}
      </div>
      <div style="display:contents" inert={full} onFocusIn={track} onFocusOut={track} onInputCapture={track} onPointerDownCapture={track}>
        {children}
      </div>
    </div>
  )
}

function Console({ tabId, onReady }: { tabId: string; onReady: (ready: boolean) => void }) {
  const bridge = useBridge()
  useLayoutEffect(() => () => {
    // Уходит и страница, ещё не подтвердившая ни одного кадра.
    onReady(false)
    noteConsolesMissed([tabId])
    askHost(() => bridge.reportTerminalDrawn?.(tabId, null))
  }, [tabId])
  return (
    <div class={styles.console}>
      <TerminalContainer tabId={tabId} active zen onReady={onReady} />
    </div>
  )
}
