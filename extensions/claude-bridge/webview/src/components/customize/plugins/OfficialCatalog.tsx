import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { errorText, ownErrors } from '../../../lib/own-errors'
import { Button } from '../../ui/Button'
import styles from './PluginsPanel.module.css'

const ADDRESS = 'anthropics/claude-plugins-official'

/** What the Anthropic tab shows before its catalogue is on this computer. */
export function OfficialCatalog({ onAdded }: { onAdded: (name: string) => void }): JSX.Element {
  const bridge = useBridge()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function add(): Promise<void> {
    setBusy(true)
    setError('')
    try {
      onAdded((await ownErrors(bridge).addMarketplace(null, ADDRESS, null)).name)
    } catch (failure) {
      setError(errorText(failure))
      setBusy(false)
    }
  }
  return (
    <div class={styles.placeholder}>
      The catalogue of Anthropic is not on this computer yet.
      <p style="color:var(--text-secondary);line-height:1.5;margin:var(--space-2) 0 var(--space-4)">It is downloaded from github.com/{ADDRESS}. Nothing is installed until you choose a plugin.</p>
      <Button variant="primary" onClick={() => void add()} disabled={busy}>{busy ? 'Downloading…' : 'Add the catalogue'}</Button>
      {error && <p role="alert" style="color:var(--accent-red);overflow-wrap:anywhere">The catalogue was not added: {error}</p>}
    </div>
  )
}
