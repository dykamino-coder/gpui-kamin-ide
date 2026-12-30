//! Заголовок остаётся снаружи. Лента и поле сохраняют дерево, размеры и прокрутку.
import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useState } from 'preact/hooks'
import { tabs } from '../../signals/tabs'
import { onePage, tabHibernation } from '../../signals/ui'
import { activeEngineRefusal } from '../../signals/engine-refusal'
import { engineInfo } from '../../signals/agent'
import { noteConsolesMissed } from '../../signals/terminal-cold'
import { useBridge } from '../../hooks/useBridge'
import { askHost } from '../../lib/page-shown'
import { QUIET_MS } from '../../lib/wait-clock'
import { WaitingCue } from '../common/WaitingCue'
import { TerminalContainer } from './TerminalContainer'
import styles from './ZenBody.module.css'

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
  const asleep = tab?.dormant || tabHibernation.value.get(tabId) === 'asleep'
  const refusal = activeEngineRefusal.value
  const info = engineInfo(tab?.engine)
  const live = showConsole && !!info.hasConsole && !refusal && !asleep && tab?.status === 'connected'
  // Пока нет терминала, остаются обычные действия чата, в том числе пробуждение
  // первым сообщением, повтор запуска, смена движка и выбор истории.
  return (
    <div class={styles.body}>
      <div class={styles.chat} inert={live}>
        <div class={styles.feed}>
          <div class={styles.feed} inert={showConsole} style={showConsole && !live ? 'visibility:hidden' : undefined}>{feed}</div>
          {showConsole && !live && (
            <div class={styles.state} role="status">
              {refusal || tab?.status === 'error' ? 'Console paused' :
                asleep ? 'This chat is asleep. Send a message to start the console.' :
                !info.hasConsole ? `${info.name} has no console. Continue in chat.` :
                tab?.status === 'connecting' ? <WaitingCue compact title="Connecting to session…" /> :
                'Console disconnected. Reconnect in the chat header.'}
            </div>
          )}
        </div>
        {children}
      </div>
      {live && <Console key={tabId} tabId={tabId} log={info.consoleLogOnly} />}
    </div>
  )
}

function Console({ tabId, log }: { tabId: string; log?: boolean }) {
  const bridge = useBridge()
  useLayoutEffect(() => () => {
    // Уходит и страница, ещё не подтвердившая ни одного кадра.
    noteConsolesMissed([tabId])
    askHost(() => bridge.reportTerminalDrawn?.(tabId, null))
  }, [tabId])
  return (
    <div class={styles.console} style={`--zen-quiet:${QUIET_MS}ms`}>
      <TerminalContainer tabId={tabId} active zen />
      {log && <div class={styles.log}>Output only · Ctrl+C to interrupt</div>}
    </div>
  )
}
