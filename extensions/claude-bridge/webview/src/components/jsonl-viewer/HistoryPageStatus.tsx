//! The same space in the timeline for a page in flight and its retry action.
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
}

export function HistoryPageStatus({ tab, failed, retry, older }: Props) {
  // Both links must be back before an older page can reach this view.
  const online = workspaceOnline.value && tabs.value.some(t => t.id === tab && t.status === 'connected')
  const previous = useRef(online)
  useEffect(() => {
    const reconnected = !previous.current && online
    previous.current = online
    if (reconnected) retry()
  }, [online])

  return (
    <div class={styles.empty + ' ' + styles.gap} role={failed ? 'alert' : 'status'}>
      {failed ? (
        <>
          <i class="fas fa-triangle-exclamation" aria-hidden="true" />
          <span>{older ? 'Older messages could not be loaded.' : 'Missing messages could not be loaded.'}</span>
          <Button variant="secondary" icon="fa-rotate" onClick={retry}>Retry</Button>
        </>
      ) : <LoadingCue compact title={older ? 'Loading older messages…' : 'Loading missing messages…'} />}
    </div>
  )
}
