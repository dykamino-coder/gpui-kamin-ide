// The project of the open chat, when its settings declare hooks: how many of
// them may run, and the way to change that. A hook nobody allowed never reaches
// the list of active hooks below, so without this line it would seem lost.
import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { projectHookOwner, requestHookApproval, waitingHooks, type PendingApproval } from './hook-approval-queue'
import styles from './ProjectHooksReview.module.css'

export function ProjectHooksReview({ folder }: { folder: string }): JSX.Element | null {
  const bridge = useBridge()
  const [review, setReview] = useState<PendingApproval>()
  useEffect(() => {
    let live = true
    const read = () => {
      void bridge.hooksListPendingPluginApprovals(projectHookOwner(folder))
        .then(([entry]) => { if (live) setReview(entry) })
        .catch(() => { /* the line stays as it was */ })
    }
    read()
    const stop = bridge.onPluginHooksReviewed(read)
    return () => { live = false; stop?.() }
  }, [folder])

  if (!review) return null
  const total = review.hooks.length
  const allowed = total - waitingHooks(review).length
  return (
    <div class={styles.row} title={folder}>
      <span>Project hooks: {allowed === 0 ? 'none' : allowed === total ? 'all' : allowed} of {total} allowed</span>
      <Button onClick={() => requestHookApproval(review.pluginId)}>Review</Button>
    </div>
  )
}
