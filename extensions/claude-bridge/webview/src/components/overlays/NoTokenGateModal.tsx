import type { JSX } from 'preact'
import { useState, useEffect } from 'preact/hooks'
import { useBridge } from '../../hooks/useBridge'
import { hasToken, onePage, sidebarMode, activeCustomizePanel } from '../../signals/ui'
import { RestoringContent, waitingTextLeft } from '../layout/EmptyState'
import { firstScreenShown } from '../../lib/first-screen'
import { ownErrors } from '../../lib/own-errors'
import { Button } from '../ui/Button'

import { Field, TextInput } from '../ui/Field'
import { PanelTabs } from '../ui/PanelTabs'
import styles from './NoTokenGateModal.module.css'

/**
 * Accept free-form server URLs and return a canonical `ws(s)://host[:port]`
 * WITHOUT the `/ws/session` suffix. ConnectionManager tacks that on when it
 * opens the socket — duplicating it here doubles the path and the WS hangs
 * in "Connecting" forever.
 * Supported shapes:
 *   host                                 → ws://host:3456
 *   host:port                            → ws://host:port
 *   http://host[:port][/path]            → ws://host[:port] (path dropped)
 *   https://host[:port][/path]           → wss://host[:port]
 *   ws(s)://host[:port][/anypath]        → ws(s)://host[:port]
 */
function normalizeServerUrl(input: string): string {
  const raw = input.trim()
  if (!raw) return ''
  const m = raw.match(/^([a-zA-Z][a-zA-Z0-9+\-.]*):\/\/(.+)$/)
  let scheme = ''
  let rest = raw
  if (m) {
    scheme = m[1]!.toLowerCase()
    rest = m[2]!
  }
  // Strip path — ConnectionManager appends /ws/session itself.
  const hostAndPort = rest.split(/[\/?#]/)[0] || rest
  const targetScheme = scheme === 'https' || scheme === 'wss'
    ? 'wss'
    : scheme === 'http' || scheme === 'ws'
      ? 'ws'
      : 'ws'
  // Default port 3456 when the host has no explicit port and is localhost-ish
  let finalHost = hostAndPort
  if (!/:\d+$/.test(finalHost) && /^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/.test(finalHost)) {
    finalHost = `${finalHost}:3456`
  }
  return `${targetScheme}://${finalHost}`
}

/** Mirror the normalize logic for the HTTP base used by /api/dashboard/tokens. */
function httpBaseFromServerUrl(serverUrl: string): string {
  const canonical = normalizeServerUrl(serverUrl) || serverUrl
  return canonical
    .replace(/^wss:\/\//, 'https://')
    .replace(/^ws:\/\//, 'http://')
    .replace(/\/ws\/session$/, '')
}

export function NoTokenGateModal(): JSX.Element | null {
  const bridge = useBridge()
  const [serverUrl, setServerUrl] = useState('ws://localhost:3456')
  const [machineId, setMachineId] = useState('')
  // The form is shown once, with all it says: nothing in it comes later.
  const [ready, setReady] = useState(false)
  const [pasteMode, setPasteMode] = useState(false)
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let gone = false, shown: ReturnType<typeof setTimeout> | undefined
    void Promise.all([
      bridge.getConfig().catch(() => undefined /* first-launch */),
      bridge.getMachineId().catch(() => 'this-machine'),
    ]).then(([config, machine]) => {
      if (gone) return
      if (config?.serverUrl) setServerUrl(config.serverUrl)
      setMachineId(machine)
      const left = waitingTextLeft()
      if (left) shown = setTimeout(() => setReady(true), left)
      else setReady(true)
    })
    return () => { gone = true; clearTimeout(shown) }
  }, [])

  const asked = hasToken.value === false
  // The form is the first screen then, and what it says waits for that.
  useEffect(() => { if (asked) firstScreenShown() }, [asked])

  if (!asked) return null
  if (!ready) return <div class={styles.page} aria-busy="true"><RestoringContent /></div>
  // One of all the chats on the screen asks for it.
  if (onePage.value?.front === false) return (
    <div class={styles.page}>
      <div class={styles.waiting}><strong>{onePage.value.name}<span class="session-folder" /></strong><p>Waiting for the bridge token</p></div>
    </div>
  )

  const canonicalUrl = normalizeServerUrl(serverUrl)
  const httpUrl = httpBaseFromServerUrl(serverUrl)

  /** Keeps what else is configured, like the voice input. */
  async function connect(value: string): Promise<void> {
    await ownErrors(bridge).setConfig({ ...await ownErrors(bridge).getConfig(), serverUrl: canonicalUrl, token: value })
    sidebarMode.value = 'sessions'
    activeCustomizePanel.value = null
    hasToken.value = true
  }

  async function handleCreate(): Promise<void> {
    if (!machineId) { setError('Machine id unavailable'); return }
    setBusy(true); setError(null)
    try {
      // Server is idempotent on `name`: if a token with this name already
      // exists (e.g. app reinstalled on the same machine), it returns the
      // existing token with HTTP 200 instead of issuing a duplicate.
      const name = machineId
      // Routed through the ext-host (Node) — the sandboxed webview can't fetch
      // the http server directly (CSP `connect-src 'self' https:`).
      const data = await (ownErrors(bridge) as unknown as {
        createToken: (httpBase: string, name: string) => Promise<{ token: string; name: string }>
      }).createToken(httpUrl, name)
      if (!data?.token) throw new Error('Server did not return a token')
      await connect(data.token)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally { setBusy(false) }
  }

  async function handleSavePaste(): Promise<void> {
    if (!token.trim()) { setError('Token is required'); return }
    setBusy(true); setError(null)
    try {
      await connect(token.trim())
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally { setBusy(false) }
  }

  const blocked = busy || !canonicalUrl || (!pasteMode && !machineId)
  const action = pasteMode ? (busy ? 'Connecting...' : 'Connect') : (busy ? 'Creating...' : 'Create token')
  return (
    <div class={styles.page}>
      <form class={styles.form} aria-labelledby="gate-title" onSubmit={event => {
        event.preventDefault()
        if (!blocked) void (pasteMode ? handleSavePaste() : handleCreate())
      }}>
        <header>
          <h1 id="gate-title">Set up your bridge token</h1>
          <p>{pasteMode ? 'Use a token you already have on this server.'
            : 'Create a token for this computer on your server.'}</p>
        </header>
        <Field label="Server URL" htmlFor="gate-url" hint={<code class={styles.address}>{canonicalUrl !== serverUrl && canonicalUrl}</code>}>
          <TextInput id="gate-url" type="text" value={serverUrl} disabled={busy} spellcheck={false}
            onInput={e => setServerUrl(e.currentTarget.value)} placeholder="localhost:3456" />
        </Field>
        <PanelTabs label="Token setup" disabled={busy}
          tabs={[{ key: 'new', label: 'New token' }, { key: 'paste', label: 'I have a token' }]}
          active={pasteMode ? 'paste' : 'new'}
          onChange={key => { setPasteMode(key === 'paste'); setError(null) }} />
        <div class={styles.slot}>
          {pasteMode ? (
            <Field label="Token" htmlFor="gate-token">
              <TextInput id="gate-token" type="password" value={token} disabled={busy}
                autoComplete="off" onInput={e => setToken(e.currentTarget.value)} />
            </Field>
          ) : (
            <p>Named after this computer: <code title={machineId}>{machineId || '…'}</code></p>
          )}
        </div>
        <div class={styles.footer}>
          <div role="alert" class={styles.error}>{error}</div>
          <Button class="ade-submit" type="submit" variant="primary" disabled={blocked}
            icon={busy ? 'fa-spinner fa-spin' : undefined}>{action}</Button>
        </div>
      </form>
    </div>
  )
}
