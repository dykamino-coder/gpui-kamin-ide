//! One row of the timeline for a page in flight and its retry action: a line above
//! the oldest rows, or most of a screen where rows are missing between two others.
import type { RefObject } from 'preact'
import { useEffect, useRef } from 'preact/hooks'
import { workspaceOnline } from '../../signals/connection'
import { tabs } from '../../signals/tabs'
import { LoadingCue } from '../common/LoadingCue'
import { Button } from '../ui/Button'
import styles from './JsonlViewer.module.css'

interface Props {
  tab: string
  failed: boolean
  retry: () => void
  older?: boolean
  frame?: RefObject<HTMLDivElement | null>
}

export function HistoryPageStatus({ tab, failed, retry, older, frame }: Props) {
  // Both links must be back before an older page can reach this view.
  const online = workspaceOnline.value && tabs.value.some(t => t.id === tab && t.status === 'connected')
  const previous = useRef(online)
  useEffect(() => {
    const reconnected = !previous.current && online
    previous.current = online
    if (reconnected) retry()
  }, [online])

  const cue = failed ? (
    <>
      <i class="fas fa-triangle-exclamation" aria-hidden="true" />
      <span>{older ? 'Older messages could not be loaded.' : 'Missing messages could not be loaded.'}</span>
      <Button variant="secondary" icon="fa-rotate" onClick={retry}>Retry</Button>
    </>
  ) : <LoadingCue compact title={older ? 'Loading older messages…' : 'Loading missing messages…'} />
  const role = failed ? 'alert' : 'status'
  if (older) return <div class={styles.empty + ' ' + styles.pageCue} role={role}>{cue}</div>
  return (
    <div ref={frame} class={styles.gap} role={role}>
      <div class={styles.empty + ' ' + styles.gapCue}>{cue}</div>
    </div>
  )
}
