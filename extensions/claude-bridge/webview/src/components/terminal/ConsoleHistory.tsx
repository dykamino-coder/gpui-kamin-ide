import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { hasCliXmlTags } from '@kamin/bridge-client/transcript'
import { withoutBridgeContext } from '@kamin/bridge-submissions'
import { useBridge } from '../../hooks/useBridge'
import { askHost } from '../../lib/page-shown'
import { isBrowserHost } from '../../lib/webview-api'
import { engineInfo } from '../../signals/agent'
import { tabs } from '../../signals/tabs'
import { engineSwitchByTab, engineSwitchLabel } from '../../signals/engine-switch'
import { getJsonlEntries } from '../../signals/jsonl-store'
import { displayedMessage } from '../../signals/message-display'
import type { JsonlEntryData } from '../../types/jsonl'
import { withoutPasteWrapper } from '../../../shared/pasted-content'
import { QuietNote } from '../common/QuietNote'
import { WaitingCue } from '../common/WaitingCue'
import { extractTag } from '../jsonl-viewer/cli-xml'
import styles from './ConsoleHistory.module.css'

/** A command as it was typed; the CLI's other markup is not text. */
function typedText(text: string): string {
  if (!hasCliXmlTags(text)) return text
  return [extractTag(text, 'command-name'), extractTag(text, 'command-args')].filter(Boolean).join(' ')
}

/** A short plain-text tail. No raw terminal escapes, thinking, tools or sidechains. */
function recent(tabId: string, entries: JsonlEntryData[]) {
  const out = []
  let left = 32_768
  for (let i = entries.length - 1; i >= 0 && left > 0 && out.length < 40; i--) {
    const row = entries[i]!
    if (row.isMeta || row.isSidechain || (row.type !== 'user' && row.type !== 'assistant')) continue
    const { content } = displayedMessage(tabId, row).message ?? {}
    const raw = typeof content === 'string' ? content : (content ?? [])
      .flatMap(b => b.type === 'text' && typeof b.text === 'string' ? [b.text] : []).join('\n')
    const text = typedText(withoutPasteWrapper(withoutBridgeContext(raw)).trim())
    if (!text) continue
    const time = Date.parse(row.timestamp ?? '')
    out.push({ user: row.type === 'user', engine: row.engine, text: text.length > left ? '…' + text.slice(-left) : text,
      clock: Number.isFinite(time) ? new Date(time).toTimeString().slice(0, 8) : '' })
    left -= text.length
  }
  return out.reverse()
}

export function ConsoleHistory({ tabId, reason, standalone }: { tabId: string; reason?: string; standalone?: boolean }) {
  const bridge = useBridge()
  const [tail, set] = useState<JsonlEntryData[]>([])
  const native = standalone && !isBrowserHost()
  useLayoutEffect(() => {
    if (!native || !bridge?.onJsonlEntries) return
    const off = bridge.onJsonlEntries((id, rows) => { if (id === tabId) set(rows) })
    askHost(() => bridge.requestJsonlReplay(tabId))
    return off
  }, [native, tabId])
  const rows = recent(tabId, native ? tail : getJsonlEntries(tabId))
  const current = engineInfo(tabs.value.find(t => t.id === tabId)?.engine)
  const move = engineSwitchByTab.value.get(tabId)
  const note = move ? engineSwitchLabel(move.step, engineInfo(move.engine).name, current.name) : reason
  const starting = 'Starting the console…'
  const log = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [tabId, rows.length])
  return (
    <div class={styles.history}>
      {!!rows.length && <div ref={log} class={styles.messages}>
        Recent messages from this chat
        {rows.map(({ user, engine, text, clock }) => <div class={styles.row}>
          <strong class={user ? styles.user : styles.agent}>{user ? '❯ You' : '● ' + (engine ? engineInfo(engine) : current).name}</strong>  {clock}
          <div class={styles.text}>{text}</div>
        </div>)}
      </div>}
      <div class={styles.status} role="status">
        {note ? <span>{note}</span> : rows.length
          ? <QuietNote>{starting}</QuietNote>
          // In a card of a chat it goes on with the sign of that chat.
          : <WaitingCue chat={!standalone} title={starting} />}
      </div>
    </div>
  )
}
