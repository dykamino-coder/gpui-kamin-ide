import type { JSX } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { TextInput } from '../../ui/Field'
import { Button } from '../../ui/Button'
import styles from './MarketplaceCloneForm.module.css'
import { ownErrors } from '../../../lib/own-errors'

interface Props {
  onDone: (name: string) => void
  onCancel: () => void
}

export function MarketplaceCloneForm({ onDone, onCancel }: Props): JSX.Element {
  const bridge = useBridge()
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  /** Asked for only when the marketplace's own name cannot be used. */
  const [name, setName] = useState<string | null>(null)
  const [username, setUsername] = useState('oauth2')
  const [showAuth, setShowAuth] = useState(false)
  const [label, setLabel] = useState('Add')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const asked = name !== null
  const nameField = useRef<HTMLInputElement>(null)
  useEffect(() => { if (asked) nameField.current?.focus() }, [asked])

  async function handleClone(): Promise<void> {
    const raw = url.trim()
    if (!raw || busy) return
    setBusy(true)
    setLabel('Adding…')
    setError(null)
    try {
      const auth = token.trim() ? { username: username.trim() || 'oauth2', token: token.trim() } : null
      const added = await ownErrors(bridge).addMarketplace(name?.trim() || null, raw, auth)
      setUrl('')
      setName(null)
      setToken('')
      setLabel('Add')
      setBusy(false)
      onDone(added.name)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setLabel('Retry')
      if (/^MARKETPLACE_/.test(String((err as { code?: unknown }).code))) setName(name ?? '')
      setError(msg)
      setBusy(false)
    }
  }

  return (
    <div class={styles.form}>
      <div class={styles.row}>
        <TextInput
          class={styles.input}
          type="text"
          aria-label="Marketplace source"
          placeholder="owner/repo · https://github.com/user/repo.git · /absolute/local/path"
          value={url}
          disabled={busy}
          onInput={(e) => { setUrl((e.target as HTMLInputElement).value); setName(null) }}
          onKeyDown={(e) => { if (e.key === 'Enter') handleClone() }}
        />
        <Button variant="primary" onClick={handleClone} disabled={busy}>{label}</Button>
        <Button variant="secondary" onClick={onCancel} disabled={busy}>Cancel</Button>
      </div>
      {asked && (
        <div class={styles.row}>
          <TextInput
            inputRef={nameField}
            class={styles.input}
            type="text"
            aria-label="Marketplace name"
            placeholder="Another name for this marketplace"
            value={name}
            disabled={busy}
            onInput={(e) => setName((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleClone() }}
          />
        </div>
      )}
      {!showAuth && (
        <Button variant="ghost" class={styles.toggleAuth} onClick={() => setShowAuth(true)}>
          + Add personal access token (for private repos)
        </Button>
      )}
      {showAuth && (
        <>
          <div class={styles.row}>
            <TextInput
              class={`${styles.input} ${styles.inputNarrow}`}
              type="text"
              aria-label="Username"
              placeholder="username (oauth2)"
              value={username}
              disabled={busy}
              onInput={(e) => setUsername((e.target as HTMLInputElement).value)}
            />
            <TextInput
              class={styles.input}
              type="password"
              aria-label="Personal access token"
              placeholder="personal access token (glpat-… / ghp_…)"
              value={token}
              disabled={busy}
              onInput={(e) => setToken((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleClone() }}
            />
          </div>
          <div class={styles.hint}>
            Token is baked into the URL saved in <code>~/.kbridge/plugins/known_marketplaces.json</code> so Bridge can update the marketplace. For GitLab use <code>oauth2</code> as username with a Personal Access Token (scope: <code>read_repository</code>).
          </div>
        </>
      )}
      {error && (
        <div class={styles.error}>{error}</div>
      )}
    </div>
  )
}
