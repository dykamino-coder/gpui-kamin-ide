//! Панель журнала подписывается до чтения снимка и публикует поток по кадрам.
import { Choices, Choice } from '../../ui/Choices'
import { TextInput } from '../../ui/Field'
import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import { useEffect, useMemo, useReducer, useRef, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { LogBuffer, type LevelFilter } from './log-buffer'
import { LogList } from './LogList'
import { copyWithFeedback } from '../../../lib/clipboard'
import { errorText, ownErrors } from '../../../lib/own-errors'
import { PanelError } from '../../ui/PanelError'
import styles from './LogsPanel.module.css'

import { logClock } from '../../../lib/log-clock'

export function LogsPanel(): JSX.Element {
  const bridge = useBridge()
  const [buffer] = useState(() => new LogBuffer())
  const [revision, publish] = useReducer((n: number, _: void) => n + 1, 0)
  const [filter, setFilter] = useState<LevelFilter>('all')
  const [search, setSearch] = useState('')
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const { counts } = buffer
  const clears = useRef(0)

  useEffect(() => {
    const generation = clears.current
    let subscribed = true
    const acceptSnapshot = () => subscribed && generation === clears.current
    let frame: number | undefined
    const offEntry = bridge?.onLogEntry?.(entry => {
      buffer.pending.add(entry)
      frame ??= requestAnimationFrame(() => {
        frame = undefined
        if (!buffer.pending.length) return
        buffer.flush()
        publish()
      })
    })
    const offClear = bridge?.onLogsCleared?.(through => {
      clears.current++
      buffer.clear(through)
      publish()
    })
    ;(bridge && ownErrors(bridge))?.listLogs?.().then(list => {
      if (!acceptSnapshot() || !list?.length) return
      buffer.snapshot(list)
      publish()
    }).catch((error: unknown) => { if (acceptSnapshot()) setLoadError(errorText(error)) })
    return () => {
      subscribed = false
      if (frame !== undefined) cancelAnimationFrame(frame)
      offEntry?.()
      offClear?.()
    }
  }, [bridge, attempt, buffer])

  function choose(level: LevelFilter, text = search) {
    buffer.filter(level, text)
    setFilter(level)
    setSearch(text)
    publish()
  }

  async function handleClear(): Promise<void> {
    await bridge?.clearLogs?.()
    // Старые хосты не присылают границу очистки.
    clears.current++
    buffer.clear(0)
    publish()
  }

  async function handleCopy(): Promise<void> {
    if (buffer.pending.length) {
      buffer.flush()
      publish()
    }
    const text = Array.from({ length: buffer.length }, (_, i) => {
      const e = buffer.at(i).entry
      const head = `[${logClock(e.ts)}] [${e.level.toUpperCase()}] [${e.source}] ${e.message}`
      return e.stack ? `${head}\n${e.stack}` : head
    }).join('\n')
    await copyWithFeedback(text, 'Logs copied')
  }

  const toolbar = useMemo(() => (
    <div class={styles.toolbar}>
      <Choices label="Log level" class={styles.filters}>
        <FilterChip label={`All (${buffer.size})`} active={filter === 'all'} onClick={() => choose('all')} />
        <FilterChip label={`Errors (${counts.error})`} active={filter === 'error'} color="var(--accent-red)" onClick={() => choose('error')} />
        <FilterChip label={`Warnings (${counts.warn})`} active={filter === 'warn'} color="var(--accent-yellow)" onClick={() => choose('warn')} />
        <FilterChip label={`Info (${counts.info})`} active={filter === 'info'} onClick={() => choose('info')} />
      </Choices>
      <TextInput compact aria-label="Filter log"
        class={styles.search}
        type="text"
        placeholder="Filter by text or source…"
        value={search}
        onInput={(e) => choose(filter, (e.target as HTMLInputElement).value)}
      />
      <Button onClick={handleCopy} title="Copy filtered log to clipboard">
        <i class="fas fa-copy" /> Copy
      </Button>
      <Button variant="danger" onClick={handleClear} title="Clear log buffer">
        <i class="fas fa-trash" /> Clear
      </Button>
    </div>
  ), [bridge, buffer, buffer.size, counts.error, counts.warn, counts.info, filter, search])

  return (
    <div class={styles.panel}>
      {toolbar}
      {loadError && <PanelError message={loadError} kept={buffer.size > 0} onRetry={() => { setLoadError(''); setAttempt(attempt + 1) }} />}
      <LogList buffer={buffer} revision={revision} loadError={loadError} />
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
