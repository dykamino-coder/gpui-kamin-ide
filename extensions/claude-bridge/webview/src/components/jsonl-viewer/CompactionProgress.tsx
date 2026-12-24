import { useEffect, useState } from 'preact/hooks'
import { compactingTabs } from '../../signals/compaction'
import { formatElapsed } from './compaction-time'
import styles from './CompactionProgress.module.css'

/** A running compaction, in the place where its result will stand. */
export function CompactionProgress({ tabId }: { tabId: string | null | undefined }) {
  const started = tabId ? compactingTabs.value.get(tabId) : undefined
  return started === undefined ? null : <Running key={`${tabId}:${started}`} started={started} />
}

function Running({ started }: { started: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <div class={styles.card} role="status">
      <i class={`fas fa-compress ${styles.icon}`} aria-hidden="true" />
      <div class={styles.text}>
        <span class={styles.title}>Compacting conversation…</span>
        <span class={styles.note}>Earlier messages are being summarized. A message you send now goes after it.</span>
      </div>
      {/* Not announced every second. */}
      <span class={styles.time} aria-hidden="true">{formatElapsed(now - started)}</span>
      <span class={styles.track} aria-hidden="true" />
    </div>
  )
}