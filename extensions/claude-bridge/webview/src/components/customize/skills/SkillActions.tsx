import { useState } from 'preact/hooks'
import type { JSX } from 'preact'
import { useBridge } from '../../../hooks/useBridge'
import { isBrowserHost } from '../../../lib/webview-api'
import { ContainerPathButton } from '../shared/ContainerPathButton'
import { ForeignActions, type Foreign } from '../shared/ForeignActions'
import styles from './SkillActions.module.css'

interface Props {
  path: string
  canDelete: boolean
  onDeleted?: () => void
  /** It is in the folder of another program. */
  foreign?: Foreign | false
}

export function SkillActions({ path, canDelete, onDeleted, foreign }: Props): JSX.Element {
  const bridge = useBridge()

  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')
  async function handleDelete(): Promise<void> {
    if (deleting) return
    setDeleting(true)
    setError('')
    try {
      await bridge.deleteSkill(path)
      onDeleted?.()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not delete this skill.')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div class={styles.actions}>
      {isBrowserHost() ? <ContainerPathButton path={path} /> : <>
        <button class={styles.primary} onClick={() => bridge.openSkill(path)}>
          Open in editor
        </button>
        <button class={styles.secondary} onClick={() => bridge.showSkillInFolder(path)}>
          <i class="fas fa-folder-open" /> Show in Explorer
        </button>
      </>}
      {foreign && <ForeignActions path={path} {...foreign} />}
      {canDelete && (
        <button class={styles.danger} disabled={deleting} onClick={handleDelete}>Delete</button>
      )}
      {error && <span class={styles.error} role="alert">{error}</span>}
    </div>
  )
}
