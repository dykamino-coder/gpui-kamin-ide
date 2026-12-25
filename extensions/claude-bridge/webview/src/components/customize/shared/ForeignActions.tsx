import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import styles from '../skills/SkillActions.module.css'

export interface Foreign {
  enabled: boolean
  onChanged: () => void
  onCopied: () => void
}

/** What a person can do here with a skill, command or agent of Claude Code. */
export function ForeignActions({ path, enabled, onChanged, onCopied }: Foreign & { path: string }): JSX.Element {
  const bridge = useBridge()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function run(change: () => Promise<void>, done: () => void): Promise<void> {
    setBusy(true)
    setError('')
    try {
      await change()
      done()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button class={styles.secondary} disabled={busy} onClick={() => void run(() => bridge.copyComponent(path), onCopied)}>
        <i class="fas fa-copy" /> Copy to Bridge
      </button>
      <button class={styles.secondary} disabled={busy} onClick={() => void run(() => bridge.setComponentEnabled(path, !enabled), onChanged)}>
        <i class="fas fa-power-off" /> {enabled ? 'Turn off' : 'Turn on'}
      </button>
      <span class={styles.note}>
        {enabled ? '' : 'Turned off: chats do not get it. '}It is in the folder of Claude Code, which Bridge does not change. Copy it to Bridge to edit it here.
      </span>
      {error && <span class={styles.error} role="alert">{error}</span>}
    </>
  )
}
