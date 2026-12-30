import { Choices, Choice } from '../../ui/Choices'
import { TextInput } from '../../ui/Field'
import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { copyWithFeedback } from '../../../lib/clipboard'
import { errorText, ownErrors } from '../../../lib/own-errors'
import { PanelError } from '../../ui/PanelError'
import styles from './LogsPanel.module.css'

import { LOG_CAPACITY, type LogEntry } from '@kamin/bridge-contracts/bridge-log'

type LevelFilter = 'all' | 'error' | 'warn' | 'info'

function fmtTime(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

export function LogsPanel(): JSX.Element {
  const bridge = useBridge()
  const [entries, setEntries] = useState<LogEntry[]>([])
  const [filter, setFilter] = useState<LevelFilter>('all')
  const [search, setSearch] = useState('')
  const [expanded, setExpanded] = useState<LogEntry | null>(null)
  const [stickBottom, setStickBottom] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  // Subscribe before taking the snapshot. A clear supersedes an in-flight read.
  useEffect(() => {
    let acceptSnapshot = true
    const offEntry = bridge?.onLogEntry?.(entry => {
      setEntries(prev => [...prev.slice(1 - LOG_CAPACITY), entry])
    })
    const offClear = bridge?.onLogsCleared?.(through => {
      acceptSnapshot = false
      setEntries(prev => prev.filter(entry => (entry.seq ?? 0) > through))
      setExpanded(null)
    })
    ;(bridge && ownErrors(bridge))?.listLogs?.().then(list => {
      if (!acceptSnapshot || !list?.length) return
      const last = list.at(-1)?.seq ?? 0
      setEntries(live => [...list, ...live.filter(e => (e.seq ?? Infinity) > last)].slice(-LOG_CAPACITY))
    }).catch((error: unknown) => { if (acceptSnapshot) setLoadError(errorText(error)) })
    return () => { acceptSnapshot = false; offEntry?.(); offClear?.() }
  }, [bridge, attempt])

  // Auto-scroll stick logic.
  useEffect(() => {
    if (!stickBottom) return
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [entries, stickBottom])

  function onScroll(e: Event): void {
    const el = e.currentTarget as HTMLDivElement
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 20
    setStickBottom(atBottom)
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return entries.filter(e => {
      if (filter !== 'all' && e.level !== filter) return false
      if (q && !(e.message.toLowerCase().includes(q) || e.source.toLowerCase().includes(q))) return false
      return true
    })
  }, [entries, filter, search])

  async function handleClear(): Promise<void> {
    await bridge?.clearLogs?.()
    // Older hosts do not emit a clear boundary.
    setEntries(prev => prev.filter(e => e.seq !== undefined))
    setExpanded(null)
  }

  async function handleCopy(): Promise<void> {
    const text = filtered.map(e => {
      const head = `[${fmtTime(e.ts)}] [${e.level.toUpperCase()}] [${e.source}] ${e.message}`
      return e.stack ? `${head}\n${e.stack}` : head
    }).join('\n')
    await copyWithFeedback(text, 'Logs copied')
  }

  const counts = useMemo(() => ({
    error: entries.filter(e => e.level === 'error').length,
    warn: entries.filter(e => e.level === 'warn').length,
    info: entries.filter(e => e.level === 'info').length,
  }), [entries])

  return (
    <div class={styles.panel}>
      <div class={styles.toolbar}>
        <Choices label="Log level" class={styles.filters}>
          <FilterChip label={`All (${entries.length})`} active={filter === 'all'} onClick={() => setFilter('all')} />
          <FilterChip label={`Errors (${counts.error})`} active={filter === 'error'} color="var(--accent-red)" onClick={() => setFilter('error')} />
          <FilterChip label={`Warnings (${counts.warn})`} active={filter === 'warn'} color="var(--accent-yellow)" onClick={() => setFilter('warn')} />
          <FilterChip label={`Info (${counts.info})`} active={filter === 'info'} color="var(--accent-primary)" onClick={() => setFilter('info')} />
        </Choices>
        <TextInput compact aria-label="Filter log"
          class={styles.search}
          type="text"
          placeholder="Filter by text or source…"
          value={search}
          onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
        />
        <Button onClick={handleCopy} title="Copy filtered log to clipboard">
          <i class="fas fa-copy" /> Copy
        </Button>
        <Button variant="danger" onClick={handleClear} title="Clear log buffer">
          <i class="fas fa-trash" /> Clear
        </Button>
      </div>
      {loadError && <PanelError message={loadError} kept={entries.length > 0} onRetry={() => { setLoadError(''); setAttempt(attempt + 1) }} />}
      <div class={styles.list} ref={listRef} onScroll={onScroll}>
        {filtered.length === 0 ? (
          <div class={styles.empty}>
            {entries.length === 0
              ? !loadError && 'No events captured yet.'
              : 'No entries match the current filter.'}
          </div>
        ) : filtered.map((e, i) => (
          <LogRow key={e.seq ?? `${e.ts}-${i}`} entry={e} expanded={expanded === e} onToggle={() => setExpanded(expanded === e ? null : e)} />
        ))}
      </div>
    </div>
  )
}

function FilterChip({ label, active, color, onClick }: { label: string; active: boolean; color?: string; onClick: () => void }): JSX.Element {
  return (
    <Choice chosen={active} class={styles.chip} onClick={onClick}>
      <span style={active && color ? { color } : undefined}>{label}</span>
    </Choice>
  )
}

function LogRow({ entry, expanded, onToggle }: { entry: LogEntry; expanded: boolean; onToggle: () => void }): JSX.Element {
  const levelColor = entry.level === 'error' ? 'var(--accent-red)' : entry.level === 'warn' ? 'var(--accent-yellow)' : 'var(--accent-primary)'
  const hasDetail = Boolean(entry.stack)
  return (
    <div class={`${styles.row} ${expanded ? styles.rowExpanded : ''}`} onClick={hasDetail ? onToggle : undefined}>
      <span class={styles.time}>{fmtTime(entry.ts)}</span>
      <span class={styles.level} style={`color:${levelColor}`}>{entry.level.toUpperCase()}</span>
      <span class={styles.source}>{entry.source}</span>
      <span class={styles.msg}>{entry.message}</span>
      {hasDetail && <i class={`fas ${expanded ? 'fa-chevron-down' : 'fa-chevron-right'} ${styles.arrow}`} />}
      {expanded && entry.stack && (
        <pre class={styles.stack}>{entry.stack}</pre>
      )}
    </div>
  )
}
