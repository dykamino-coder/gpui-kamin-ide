import type { JSX } from 'preact'
import { useState, useEffect, useRef } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { showToast } from '../../../signals/toasts'
import { SettingsSection } from './SettingsSection'
import { SettingsInput } from './SettingsInput'
import { SourceLeftNotice } from '../sources/SourceLeftNotice'
import { ConnectButton } from './ConnectButton'
import { ExportTranscriptsButton } from './ExportTranscriptsButton'
import { StreamingSettings } from './StreamingSettings'
import { useTokenIdentity } from './useTokenIdentity'
import { WhisperSettings } from './WhisperSettings'
import { BasePromptEditor } from './BasePromptEditor'
import { hasToken } from '../../../signals/ui'
import { setConfigAndHandleTokenChange } from '../../../lib/token-change'
import { isBrowserHost } from '../../../lib/webview-api'
import styles from './SettingsPanel.module.css'
import { PanelError } from '../../ui/PanelError'
import { QuietNote } from '../../common/QuietNote'
import { errorText, ownErrors } from '../../../lib/own-errors'

export function SettingsPanel(): JSX.Element {
  const bridge = useBridge()
  const browserHost = isBrowserHost()
  const [serverUrl, setServerUrl] = useState('ws://localhost:3456')
  const [token, setToken] = useState('')
  const [whisperUrl, setWhisperUrl] = useState('')
  const [whisperModel, setWhisperModel] = useState('')
  const [whisperToken, setWhisperToken] = useState('')
  const [configuredToken, setConfiguredToken] = useState<string | null>(null)
  // Don't auto-save while the initial getConfig is still populating the form.
  const hydrated = useRef(false)
  const [loadFailed, setLoadFailed] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    let active = true
    hydrated.current = false
    setLoadFailed(null)
    ownErrors(bridge).getConfig().then((config) => {
      if (!active) return
      setServerUrl(config.serverUrl || 'ws://localhost:3456')
      setToken(config.token || '')
      setConfiguredToken(config.token || '')
      setWhisperUrl(config.whisperUrl || '')
      setWhisperModel(config.whisperModel || '')
      setWhisperToken(config.whisperToken || '')
      hydrated.current = true
    }).catch((error) => { if (active) setLoadFailed(errorText(error)) })
    return () => { active = false }
  }, [bridge, retry])

  // Persist field edits as they happen (debounced). The panel has no Save
  // button, and the old unmount-only cleanup NEVER ran here: each customize
  // section is an always-alive iframe — it doesn't unmount on section switch,
  // and iframe teardown doesn't run Preact cleanups — so token/serverUrl
  // edits were silently lost.
  useEffect(() => {
    if (!hydrated.current) return
    const timer = setTimeout(() => {
      const tok = token.trim()
      void setConfigAndHandleTokenChange(bridge, {
        serverUrl,
        token: tok,
        whisperUrl: whisperUrl || undefined,
        whisperModel: whisperModel || undefined,
        whisperToken: whisperToken || undefined,
      }).then(() => setConfiguredToken(tok)).catch((error) => {
        // A delayed save can finish its config read after browser disconnect.
        // Do not replay the mutation; make its unconfirmed outcome visible.
        showToast({ type: 'error', title: 'Settings', message: `Settings could not be confirmed: ${errorText(error)}` })
      })
      if (!tok) hasToken.value = false
    }, 600)
    return () => clearTimeout(timer)
  }, [token, serverUrl, whisperUrl, whisperModel, whisperToken])

  const identity = useTokenIdentity(serverUrl, token)

  if (loadFailed) return <div class={styles.panel}><PanelError message={loadFailed} onRetry={() => setRetry(n => n + 1)} /></div>
  if (configuredToken === null) return <div class={styles.panel}><QuietNote>Loading settings…</QuietNote></div>
  return (
    <div class={styles.panel}>
      <SourceLeftNotice />
      <SettingsSection title="Connection">
        {browserHost && <p style="font-size:var(--fs-xs);color:var(--text-muted)">The workspace host manages this connection. Agent processes and project files live in the Linux container. Start sessions from the session sidebar.</p>}
        <SettingsInput
          label="Server URL"
          type="text"
          placeholder="ws://localhost:3456"
          value={serverUrl}
          onChange={setServerUrl}
          readOnly={browserHost}
        />
        <SettingsInput
          label="Token"
          type="password"
          placeholder="Paste your token here"
          value={token}
          onChange={setToken}
          labelHint={identity.name}
          readOnly={browserHost}
        />
        <ConnectButton
          serverUrl={serverUrl}
          token={token}
          onTokenChange={setToken}
          whisperUrl={whisperUrl}
          whisperModel={whisperModel}
          whisperToken={whisperToken}
          managed={browserHost}
        />
      </SettingsSection>

      <WhisperSettings
        url={whisperUrl}
        model={whisperModel}
        token={whisperToken}
        onUrlChange={setWhisperUrl}
        onModelChange={setWhisperModel}
        onTokenChange={setWhisperToken}
      />

      {/* Theme picker, background-notification + ConPTY toggles moved to
          KaminIDE's native Settings page — they're host/app concerns, not Bridge
          conversation settings. */}

      <SettingsSection title="Base Prompt">
        <div style="font-size:var(--fs-xs);color:var(--text-muted);padding:0 0 8px">
          {browserHost
            ? "Standing instructions for new sessions in this workspace container. They are added to Bridge's prompt; your project's CLAUDE.md still applies. Takes effect on the next session."
            : "Standing instructions sent with every session on this token. They are added to Bridge's own prompt about files on your machine; your project's CLAUDE.md still applies. Takes effect on the next session."}
        </div>
        {configuredToken === token.trim() ? <BasePromptEditor /> : <span role="status">Waiting for connection settings…</span>}
      </SettingsSection>

      <SettingsSection title="Session Logs">
        <div style="font-size:var(--fs-xs);color:var(--text-muted);padding:0 0 8px">
          {browserHost ? 'Download conversation transcripts for this token through your browser. Your browser may ask permission to download multiple files — one ' : 'Download every conversation transcript tied to this token into a folder you choose — one '}
          <code style="color:var(--text-secondary)">&lt;id&gt;.jsonl</code> per session.
        </div>
        {token.trim()
          ? <ExportTranscriptsButton />
          : <div style="font-size:var(--fs-xs);color:var(--text-muted)">Enter a token above to export its logs.</div>}
      </SettingsSection>

      <StreamingSettings serverUrl={serverUrl} identity={identity} />
    </div>
  )
}
