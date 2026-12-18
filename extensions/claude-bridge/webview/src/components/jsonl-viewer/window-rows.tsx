import type { JSX } from 'preact'
import type { JsonlEntryData } from '../../types/jsonl'
import { rowKey } from './scroll-anchor'
import { WindowRunKeys } from './window-run-keys'
import styles from './JsonlViewer.module.css'

export interface PreparedWindowRow {
  entry: JsonlEntryData
  rendered: JSX.Element
  isAssistant: boolean
}

export function renderWindowRows(prepared: PreparedWindowRow[], identity: WindowRunKeys): JSX.Element[] {
  const runs: string[][] = []
  for (let i = 0; i < prepared.length; i++) {
    if (!prepared[i]!.isAssistant) continue
    const keys: string[] = []
    for (; i < prepared.length && prepared[i]!.isAssistant; i++) {
      const key = rowKey(prepared[i]!.entry)
      if (key != null) keys.push(key)
    }
    runs.push(keys)
  }
  const runKeys = identity.assign(runs)
  let runIndex = 0
  // Keep the in-flight turn opted OUT of content-visibility so it keeps
  // painting through the stub→canonical hand-off (auto would collapse it
  // to its 80px intrinsic placeholder while off-screen). Cover the last
  // assistant entry AND everything after it — the CLI appends trailing
  // attachment/system rows, so the response isn't necessarily the very
  // last entry.
  const liveEntries = new Set<unknown>()
  {
    let li = -1
    for (let i = prepared.length - 1; i >= 0; i--) {
      if (prepared[i]!.isAssistant) {
        li = i
        break
      }
    }
    const from = li >= 0 ? li : prepared.length - 1
    for (let i = Math.max(0, from); i < prepared.length; i++) liveEntries.add(prepared[i]!.entry)
  }

  // Group consecutive assistant-like entries into a single container
  // — a real DOM wrapper that owns the bg + shadow, so the run reads
  // as one fused card instead of N siblings juggling merge classes.
  const out: JSX.Element[] = []
  let runStart = -1
  for (let i = 0; i <= prepared.length; i++) {
    const p = prepared[i]
    if (p?.isAssistant) {
      if (runStart < 0) runStart = i
      continue
    }
    if (runStart >= 0) {
      const run = prepared.slice(runStart, i)
      out.push(
        <div
          key={runKeys[runIndex++]}
          class="asst-merge-container"
        >
          {run.map((rp, ri) => {
            const mergeTop = ri > 0
            const mergeBottom = ri < run.length - 1
            const cls = [
              styles.entryWrapper,
              rp.entry.__streaming || liveEntries.has(rp.entry) ? styles.liveEntry : '',
              mergeTop ? 'asst-merge-top' : '',
              mergeBottom ? 'asst-merge-bottom' : '',
            ]
              .filter(Boolean)
              .join(' ')
            return (
              // Key on message.id (stable through the stub→canonical
              // merge) not uuid — the merge swaps the synthetic
              // `stream-<id>` uuid for the real one, and a key change
              // would REMOUNT the bubble (unmount+mount), making the
              // finished answer visibly vanish then reappear.
              <div
                key={rowKey(rp.entry) ?? ri}
                class={cls}
                data-row-key={rowKey(rp.entry) ?? undefined}
              >
                {rp.rendered}
              </div>
            )
          })}
        </div>,
      )
      runStart = -1
    }
    if (p) {
      const wrapCls = liveEntries.has(p.entry)
        ? `${styles.entryWrapper} ${styles.liveEntry}`
        : styles.entryWrapper
      out.push(
        // _ord стабилен в сторе — индексный фолбэк ремаунтил uuid-less строки при
        // prepend скролл-апа ровно в момент якорения вьюпорта (аудит #70 D8)
        <div key={rowKey(p.entry) ?? i} class={wrapCls} data-row-key={rowKey(p.entry) ?? undefined}>
          {p.rendered}
        </div>,
      )
    }
  }
  return out
}
