import { compactNumber } from '@kamin/bridge-contracts/number-format'
import { useEffect, useState } from 'preact/hooks'
import type { RunningCompaction } from '@kamin/bridge-client/transcript'
import { compactingTabs } from '../../signals/compaction'
import { formatElapsed } from './compaction-time'
import light from '../ui/WaitingLight.module.css'
import styles from './CompactionProgress.module.css'

/** A running compaction, in the place where its result will stand. */
export function CompactionProgress({ tabId }: { tabId: string | null | undefined }) {
  const running = tabId ? compactingTabs.value.get(tabId) : undefined
  return running ? <Running key={`${tabId}:${running.started}`} {...running} /> : null
}

function Running({ started, tokens }: RunningCompaction) {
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
      <span class={styles.time} aria-hidden="true" title={tokens ? 'Time and the length of the summary so far' : undefined}>
        {formatElapsed(now - started)}{tokens ? ` · ${compactNumber(tokens)} tokens` : ''}
      </span>
      <span class={`${styles.track} ${light.track}`} aria-hidden="true" />
    </div>
  )
}