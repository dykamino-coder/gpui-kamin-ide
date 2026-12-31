// Why a plugin card has no files: the marketplace gives none Bridge can read,
// or the last install failed.

import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import styles from './PluginCard.module.css'

export function PluginUnavailableNote({ declaredSourcePath, reason }: {
  declaredSourcePath?: string
  reason?: string
}): JSX.Element {
  return (
    <div class={styles.localMissingNote}>
      <i class="fas fa-ghost" style="margin-right:6px;opacity:0.7" />
      {declaredSourcePath ? 'Not shipped with this marketplace' : reason || 'The files of this plugin are not available'}
      {declaredSourcePath && (
        <span style="margin-left:6px;font-family:var(--font-mono);font-size:var(--fs-xs);color:var(--text-muted)">
          ({declaredSourcePath})
        </span>
      )}
    </div>
  )
}

export function PluginInstallError({ error, retrying, onRetry }: {
  error: string
  retrying: boolean
  onRetry: () => void
}): JSX.Element {
  return (
    <div role="alert">
      <div class={styles.brokenWarning}>
        <i class="fas fa-exclamation-triangle" style="margin-right:6px" />
        The plugin was not installed
        <div style="margin-top:6px;font-size:var(--fs-code);opacity:0.8;font-family:var(--font-mono);white-space:pre-wrap;word-break:break-word">{error}</div>
      </div>
      <div class={styles.brokenActions}>
        <Button class={styles.grow} onClick={onRetry} disabled={retrying}>
          {retrying
            ? <><i class="fas fa-spinner fa-spin" /> Retrying…</>
            : <><i class="fas fa-rotate-right" /> Retry</>}
        </Button>
      </div>
    </div>
  )
}
