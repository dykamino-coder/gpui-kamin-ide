import { Button } from '../../ui/Button'
import { useState } from 'preact/hooks'
import type { JSX } from 'preact'
import { useBridge } from '../../../hooks/useBridge'
import { isBrowserHost } from '../../../lib/webview-api'
import { openOutside } from '../../../lib/open-outside'
import { ContainerPathButton } from '../shared/ContainerPathButton'
import styles from './SkillActions.module.css'
import { ownErrors } from '../../../lib/own-errors'
import { askToConfirm } from '../../../signals/confirm'

interface Props {
  path: string
  name?: string
  /** Missing where the file is not the person's to delete. */
  onDeleted?: () => void
}

/** What a person does with the file of a skill or an agent. */
export function SkillActions({ path, name, onDeleted }: Props): JSX.Element {
  const bridge = useBridge()

  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')
  async function handleDelete(): Promise<void> {
    if (deleting) return
    const bin = isBrowserHost() ? 'the workspace trash' : 'the Recycle Bin'
    const folder = /[\\/]skills[\\/][^\\/]+[\\/]SKILL\.md$/i.test(path)
    const item = folder ? `/${name} and its entire folder` : `the file for /${name}`
    if (!await askToConfirm({
      title: 'Delete skill?',
      text: `Move ${item} to ${bin}? ${path}`,
    })) return
    setDeleting(true)
    setError('')
    try {
      await ownErrors(bridge).deleteSkill(path)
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
        <Button variant="primary" onClick={() => void openOutside(ownErrors(bridge).openSkill(path), 'The file was not opened')}>
          Open in editor
        </Button>
        <Button onClick={() => void openOutside(ownErrors(bridge).showSkillInFolder(path), 'The folder was not opened')}>
          <i class="fas fa-folder-open" /> Show in Explorer
        </Button>
      </>}
      {onDeleted && (
        <Button variant="danger" disabled={deleting} onClick={handleDelete}>Delete</Button>
      )}
      {error && <span class={styles.error} role="alert">{error}</span>}
    </div>
  )
}
